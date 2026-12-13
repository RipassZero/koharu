import type { Detector, Inpainter, Model, Quantization, Recognizer } from '@koharu/ipc/protocol'

/** The pipeline's models by id, as the backend names them; product names stay untranslated. */
export const detectors: Record<Detector, string> = {
  'koharu-layout-highres': 'Koharu Layout HighRes',
}

export const recognizers: Record<Recognizer, string> = {
  'manga-ocr-ar': 'Manga OCR AR',
  'baberu-ocr': 'Baberu OCR',
  'hayai-ocr': 'Hayai OCR',
}

export const inpainters: Record<Inpainter, string> = {
  lama: 'LaMa',
  'flux3-klein': 'FLUX.3 Klein',
  'qwen-image': 'Qwen-Image 2.1 Turbo',
  'qwen-image-uncensored': 'Qwen-Image 2.1 Uncensored',
  'ideogram-4.6': 'Ideogram 4.6 dev',
}

/** Off, then rig's portable reasoning levels, lowest first, as the settings write them. */
export const REASONING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/** The model `reference` names and its size: the one after its colon, as one of Koharu's own
 * names it (`koharu/qwen3.8-27b-uncensored:Q3_K_P`), else its default; `undefined` when the
 * list doesn't have it. */
export function findModel(
  models: Model[],
  reference: string | null | undefined,
): { model: Model; size: Quantization | undefined } | undefined {
  if (!reference) return undefined
  for (const model of models) {
    if (model.reference === reference) return { model, size: model.sizes[0] }
    if (model.sizes.length > 0 && reference.startsWith(`${model.reference}:`)) {
      const id = reference.slice(model.reference.length + 1)
      const size = model.sizes.find((size) => size.id === id)
      if (size) return { model, size }
    }
  }
  return undefined
}

/** The reference to `model` at `size`: its own for its default size, else the size after a
 * colon. */
export function sizedReference(model: Model, size: Quantization): string {
  return model.sizes[0]?.id === size.id ? model.reference : `${model.reference}:${size.id}`
}

/** A model's name, with its size when it isn't the default, or its reference when the list
 * doesn't have it. */
export function modelName(models: Model[], reference: string | null | undefined): string {
  if (!reference) return ''
  const found = findModel(models, reference)
  if (!found) return reference
  const { model, size } = found
  return size && size.id !== model.sizes[0]?.id ? `${model.name} · ${size.name}` : model.name
}

/** A model's vendor, from its `vendor/model` reference. */
export function vendorOf(reference: string): string {
  return reference.split('/', 1)[0] ?? reference
}
