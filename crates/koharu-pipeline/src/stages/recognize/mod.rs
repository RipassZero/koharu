//! Recognition: each block's source wording, read from the scan inside its
//! source's frame, with the glyphs of the page's other blocks there blanked
//! in the crop's median colour: a frame can reach over a neighbour's
//! lettering, which would be read as this block's. One call reads every page
//! the task holds. A block with no lettering style, as the text block tool
//! draws one over text detection missed, also gets its lettering measured
//! inside the box as detection measures its own, so its translation is set
//! in the source's ink and outline.

mod model;

use image::{DynamicImage, GrayImage, Luma, Rgb, RgbImage};
use koharu_ml::koharu_layout_highres::{Kind, Lettering, Mask, Typography};
use koharu_scene::{Block, LayerId, Rect, Role};
use serde::{Deserialize, Serialize};
use serde_json::json;

pub use self::model::Recognizer;
use super::{Member, Task, action, detect, key, writable};
use crate::{PipelineConfig, Stage};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
#[derive(specta::Type)]
pub struct RecognizerConfig {
    pub model: Recognizer,
}

pub(crate) async fn recognize(task: &Task, config: &PipelineConfig) -> anyhow::Result<()> {
    let members = task.members.clone();
    let read = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let mut read = Vec::new();
        for member in members {
            let _span =
                tracing::info_span!("read", stage = %Stage::Recognize, page = member.index + 1)
                    .entered();
            if let Some(crops) = crops(&member)? {
                read.push((member, crops));
            }
        }
        Ok(read)
    })
    .await??;
    if read.is_empty() {
        return Ok(());
    }
    let (members, crops): (Vec<Member>, Vec<Vec<Crop>>) = read.into_iter().unzip();
    let measured: Vec<Vec<(LayerId, Typography)>> = crops
        .iter()
        .map(|crops| {
            crops
                .iter()
                .filter_map(|crop| Some((crop.block, crop.typography?)))
                .collect()
        })
        .collect();
    let key = key(Stage::Recognize, config).expect("a recognizer is Koharu's");
    let model = config.recognizer.model;
    let (texts, language) = task
        .inference(&members.iter().collect::<Vec<_>>(), move |models| {
            let recognizer = models.get(&key, |device| model::load(model, device))?;
            let counts: Vec<usize> = crops.iter().map(Vec::len).collect();
            let (blocks, images): (Vec<LayerId>, Vec<DynamicImage>) = crops
                .into_iter()
                .flatten()
                .map(|crop| (crop.block, crop.image))
                .unzip();
            let _span = tracing::info_span!("ocr", crops = images.len()).entered();
            let texts = recognizer.inference(&images)?;
            anyhow::ensure!(
                texts.len() == images.len(),
                "{} texts for {} blocks",
                texts.len(),
                images.len()
            );
            let mut read = blocks.into_iter().zip(texts);
            let texts: Vec<Vec<(LayerId, String)>> = counts
                .into_iter()
                .map(|count| read.by_ref().take(count).collect())
                .collect();
            Ok((texts, recognizer.language()))
        })
        .await?;
    let name = model.to_string();
    for ((member, texts), measured) in members.iter().zip(texts).zip(measured) {
        let name = name.clone();
        member
            .apply(Stage::Recognize, move |session| {
                let project = session.project();
                let mut ops = Vec::new();
                for (block, text) in texts {
                    if writable(&project, block).is_none() {
                        continue;
                    }
                    let mut source = json!({"content": text, "language": language});
                    if let Some((_, typography)) = measured.iter().find(|(id, _)| *id == block) {
                        source["style"] = json!({"chars": detect::chars(Some(typography))});
                        source["direction"] = json!(if typography.vertical {
                            "vertical"
                        } else {
                            "horizontal"
                        });
                    }
                    ops.push(koharu_scene::Op::UpdateLayer {
                        layer: block.into(),
                        patch: json!({"source": source}),
                    });
                    ops.push(koharu_scene::Op::SetAttribute {
                        layer: block.into(),
                        namespace: "c2pa".to_owned(),
                        key: "ocr".to_owned(),
                        value: Some(action("c2pa.created", &name, None)),
                    });
                }
                Ok(ops)
            })
            .await?;
    }
    Ok(())
}

/// A block to read: the scan inside its source's frame, and its lettering's
/// typography when it had no style to measure it by.
struct Crop {
    block: LayerId,
    image: DynamicImage,
    typography: Option<Typography>,
}

/// Each of the page's blocks the task works on, and the scan inside its
/// source's frame; `None` when there's none.
fn crops(member: &Member) -> anyhow::Result<Option<Vec<Crop>>> {
    let Some((project, scan)) = member.scan()? else {
        return Ok(None);
    };
    let (width, height) = (scan.width(), scan.height());
    let masks: Vec<(LayerId, Rect, GrayImage)> = {
        let session = member.session.lock();
        project
            .blocks(member.page)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(id, block)| {
                let tiles = session.tiles(block.mask.id, None).ok()?;
                let (rect, mask) = tiles.coverage(width, height)?;
                Some((id, rect, mask))
            })
            .collect()
    };
    let blocks = member.blocks(&project);
    // The page's pixels, only when a block is to be measured.
    let page = blocks
        .iter()
        .any(|(_, block)| unstyled(block))
        .then(|| scan.to_rgb8());
    let crops: Vec<Crop> = blocks
        .into_iter()
        .filter_map(|(id, block)| {
            let rect = Rect::covering(block.source.bounds()?, width, height)?;
            let mut crop = scan
                .crop_imm(rect.x as u32, rect.y as u32, rect.width, rect.height)
                .to_rgb8();
            blank(&mut crop, rect, id, &masks);
            let typography = page
                .as_ref()
                .filter(|_| unstyled(block))
                .and_then(|page| measure(block, rect, page));
            Some(Crop {
                block: id,
                image: DynamicImage::ImageRgb8(crop),
                typography,
            })
        })
        .collect();
    Ok((!crops.is_empty()).then_some(crops))
}

/// Whether the block's source has no lettering style, neither size nor ink:
/// the text block tool draws one so, and detection measures every block it
/// finds ink in.
fn unstyled(block: &Block) -> bool {
    let chars = &block.source.style.chars;
    chars.size.is_none() && chars.fill.is_none()
}

/// The typography of the lettering inside `rect`, the block's source box on
/// `page`, measured as detection measures a lettering whose glyph mask is the
/// whole box: the ink split inside the box against what's around it finds
/// the glyphs, as it finds them under a detected mask.
fn measure(block: &Block, rect: Rect, page: &RgbImage) -> Option<Typography> {
    let (x, y) = (u32::try_from(rect.x).ok()?, u32::try_from(rect.y).ok()?);
    let lettering = Lettering {
        kind: match block.role {
            Role::Text => Kind::Text,
            Role::Sfx => Kind::Onomatopoeia,
        },
        score: 1.0,
        bbox: [
            x as f32,
            y as f32,
            (x + rect.width) as f32,
            (y + rect.height) as f32,
        ],
        mask: Mask {
            x,
            y,
            width: rect.width,
            height: rect.height,
            pixels: vec![u8::MAX; rect.width as usize * rect.height as usize],
        },
        bubble: None,
        panel: None,
        room: None,
    };
    lettering.typography(page)
}

/// Blanks in `crop`, the scan over `rect`, the pixels of the other blocks'
/// `masks` that block `own`'s mask doesn't hold, in the crop's median colour.
fn blank(crop: &mut RgbImage, rect: Rect, own: LayerId, masks: &[(LayerId, Rect, GrayImage)]) {
    // Each channel's middle value, the one a sort would put at `len / 2`:
    // count the pixels of each value, then add the counts up from 0 until they
    // pass the middle. An empty crop has none, and gets white.
    let middle = crop.pixels().len() / 2;
    let median: [u8; 3] = std::array::from_fn(|channel| {
        let mut counts = [0; 256];
        for pixel in crop.pixels() {
            counts[usize::from(pixel[channel])] += 1;
        }
        let mut seen = 0;
        for (value, count) in counts.into_iter().enumerate() {
            seen += count;
            if seen > middle {
                return value as u8;
            }
        }
        u8::MAX
    });
    // The crop's pixels the other blocks' masks hold, and those `own`'s do.
    // Each mask is read only where it lies over the crop.
    let (width, height) = crop.dimensions();
    let mut others = GrayImage::new(width, height);
    let mut mine = GrayImage::new(width, height);
    for (id, at, mask) in masks {
        let held = if *id == own { &mut mine } else { &mut others };
        let (left, top) = (at.x - rect.x, at.y - rect.y);
        let columns = left.max(0)..(left + mask.width() as i32).min(width as i32);
        let rows = top.max(0)..(top + mask.height() as i32).min(height as i32);
        for y in rows {
            for x in columns.clone() {
                if mask.get_pixel((x - left) as u32, (y - top) as u32)[0] != 0 {
                    held.put_pixel(x as u32, y as u32, Luma([u8::MAX]));
                }
            }
        }
    }
    for (x, y, pixel) in crop.enumerate_pixels_mut() {
        if others.get_pixel(x, y)[0] != 0 && mine.get_pixel(x, y)[0] == 0 {
            *pixel = Rgb(median);
        }
    }
}
