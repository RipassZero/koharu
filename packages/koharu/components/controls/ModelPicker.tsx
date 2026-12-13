'use client'

import { useVirtualizer } from '@tanstack/react-virtual'
import { Check, ChevronRight, LoaderCircle } from 'lucide-react'
import { useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'

import { MenuPanel } from '@/components/controls/MenuPanel'
import { PickerSearch } from '@/components/controls/PickerSearch'
import { findModel, sizedReference } from '@/lib/models'
import { vendorName } from '@/lib/vendors'
import type { Model } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  useComboboxFilteredItems,
} from '@koharu/ui/components/combobox'
import { ScrollArea } from '@koharu/ui/components/scroll-area'

/** A row of the list: a vendor's heading, or one of its models with its place among the matches. */
type Row = { vendor: string } | { model: Model; index: number }

/** A row's height in pixels until it's drawn: a model's one line, or a vendor's heading. A model
 * whose name wraps is measured once it's drawn. */
const height = (row: Row | undefined) => (row && 'model' in row ? 28 : 24)

/** The list's height in pixels, which it opens with the model in use in the middle of. */
const LIST_HEIGHT = 288

/** Picks a model by its `vendor/model` reference, from Koharu's own and each vendor's that has a
 * key or a sign-in, as Claude's and Codex's model menus do: a search line, the models under their
 * vendors one row each, the one in use checked, and the keyboard's arrows and Enter. One of
 * Koharu's own that comes in several sizes opens a page of them, its default first, as a submenu
 * does. `onBack` gives it a heading that goes back, for a menu it opens inside of. */
export function ModelPicker({
  value,
  models,
  loading = false,
  disabled = false,
  onBack,
  onSelect,
}: {
  value: string | null
  models: Model[]
  loading?: boolean
  disabled?: boolean
  onBack?: () => void
  onSelect: (reference: string) => void
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const list = useRef<{ reveal: (index: number) => void }>(null)
  const [sizing, setSizing] = useState<Model | null>(null)
  // Each vendor's models together, the vendors in the order they first come.
  const ordered = useMemo(() => {
    const vendors = [...new Set(models.map((model) => model.vendor))]
    return vendors.flatMap((vendor) => models.filter((model) => model.vendor === vendor))
  }, [models])

  const body = (
    <Combobox<Model>
      inline
      open
      virtualized
      items={ordered}
      value={findModel(ordered, value)?.model ?? null}
      inputValue={query}
      readOnly={disabled}
      itemToStringLabel={(model) => model.name}
      isItemEqualToValue={(model, other) => model.reference === other.reference}
      filter={(model, text) => {
        const needle = text.trim().toLocaleLowerCase()
        return [model.name, model.reference, model.vendor].some((candidate) =>
          candidate.toLocaleLowerCase().includes(needle),
        )
      }}
      onInputValueChange={setQuery}
      onValueChange={(model) => {
        if (!model) return
        if (model.sizes.length > 1) setSizing(model)
        else onSelect(model.reference)
      }}
      onItemHighlighted={(_, { reason, index }) => {
        if (reason === 'keyboard') list.current?.reveal(index)
      }}
    >
      <div className='mb-0.5 border-b border-border/60 pb-1'>
        <PickerSearch query={query} label={t('modelPicker.search')} onClear={() => setQuery('')} />
      </div>
      {/* Its children come only while nothing matches, so it's empty, and hidden, otherwise. */}
      <ComboboxEmpty className='flex items-center gap-2 px-2.5 py-5 empty:hidden'>
        {loading && models.length === 0 && <LoaderCircle className='size-3.5 animate-spin' />}
        {t(
          models.length > 0
            ? 'modelPicker.noResults'
            : loading
              ? 'modelPicker.loading'
              : 'modelPicker.empty',
        )}
      </ComboboxEmpty>
      <ComboboxList aria-label={t('modelPicker.title')} className='max-h-none overflow-visible p-0'>
        {/* Anew for each query, so a filtered list starts at its top. */}
        <ModelList key={query} selected={value} ref={list} onSizes={setSizing} />
      </ComboboxList>
    </Combobox>
  )
  if (sizing) {
    return (
      <SizeList
        model={sizing}
        selected={value}
        disabled={disabled}
        onBack={() => setSizing(null)}
        onSelect={(reference) => {
          setSizing(null)
          onSelect(reference)
        }}
      />
    )
  }
  return onBack ? (
    <MenuPanel title={t('modelPicker.title')} backDisabled={disabled} onBack={onBack}>
      {body}
    </MenuPanel>
  ) : (
    <div className='min-w-0 overflow-hidden'>{body}</div>
  )
}

/** The matches under their vendors' headings. Only the rows in view exist, as a vendor such as
 * OpenRouter lists hundreds of models; `reveal` scrolls to a match the keyboard reaches. */
function ModelList({
  selected,
  ref,
  onSizes,
}: {
  selected: string | null
  ref: Ref<{ reveal: (index: number) => void }>
  onSizes: (model: Model) => void
}) {
  const { t } = useTranslation()
  const matches = useComboboxFilteredItems<Model>()
  const rows = useMemo(
    () =>
      matches.flatMap((model, index): Row[] =>
        matches[index - 1]?.vendor === model.vendor
          ? [{ model, index }]
          : [{ vendor: model.vendor }, { model, index }],
      ),
    [matches],
  )
  const chosen = findModel(matches, selected)
  const current = rows.findIndex((row) => 'model' in row && row.model === chosen?.model)
  const viewport = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport.current,
    getItemKey: (index) => {
      const row = rows[index]
      return row ? ('model' in row ? row.model.reference : `vendor:${row.vendor}`) : index
    },
    estimateSize: (index) => height(rows[index]),
    paddingStart: 2,
    paddingEnd: 2,
    overscan: 8,
    // The list opens on the model in use, wherever it is, in its middle. The virtualizer scrolls
    // here each time it takes the list, as a second mount in Strict Mode does, where a scroll of
    // the list's own would be undone.
    initialOffset: () =>
      current < 0
        ? 0
        : Math.max(
            0,
            rows.slice(0, current).reduce((top, row) => top + height(row), 2) +
              (28 - LIST_HEIGHT) / 2,
          ),
    initialRect: { width: 256, height: LIST_HEIGHT },
  })

  useImperativeHandle(ref, () => ({
    reveal: (index) =>
      virtualizer.scrollToIndex(
        rows.findIndex((row) => 'model' in row && row.index === index),
        { align: 'auto' },
      ),
  }))

  if (rows.length === 0) return null
  return (
    <ScrollArea
      className='max-h-72 min-w-0 overflow-hidden'
      viewportClassName='h-auto max-h-72 min-w-0 overscroll-contain'
      viewportRef={viewport}
    >
      <div className='relative w-full min-w-0' style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index]
          if (!row) return null
          const place = { transform: `translateY(${item.start}px)` }
          if (!('model' in row)) {
            return (
              <div
                key={item.key}
                role='presentation'
                className='absolute top-0 left-0 flex h-6 w-full items-end truncate px-2 pb-0.5 text-[10px] text-muted-foreground'
                style={place}
              >
                {vendorName(row.vendor, t)}
              </div>
            )
          }
          return (
            <ComboboxItem
              key={item.key}
              index={row.index}
              value={row.model}
              aria-label={t('modelPicker.useModel', {
                model: row.model.name,
                provider: vendorName(row.model.vendor, t),
              })}
              aria-setsize={matches.length}
              aria-posinset={row.index + 1}
              data-index={item.index}
              ref={virtualizer.measureElement}
              className='absolute top-0 left-0'
              style={place}
              // The model in use picked again opens its sizes too, which no change of value says.
              onClick={() => row.model.sizes.length > 1 && onSizes(row.model)}
            >
              {/* A name has no spaces to wrap at, and a long one differs from its neighbours only
                  at its end, such as a quantization, so it breaks anywhere rather than cut off. */}
              <span className='min-w-0 flex-1 wrap-anywhere'>{row.model.name}</span>
              {row.model.sizes.length > 1 && (
                <>
                  {row.model === chosen?.model && chosen.size && (
                    <span className='shrink-0 text-[10px] text-muted-foreground'>
                      {chosen.size.name}
                    </span>
                  )}
                  <ChevronRight className='size-3 shrink-0 text-muted-foreground' />
                </>
              )}
            </ComboboxItem>
          )
        })}
      </div>
    </ScrollArea>
  )
}

/** The sizes `model` comes in, its default first, each marked when it's downloaded and checked
 * when it's in use. */
function SizeList({
  model,
  selected,
  disabled,
  onBack,
  onSelect,
}: {
  model: Model
  selected: string | null
  disabled: boolean
  onBack: () => void
  onSelect: (reference: string) => void
}) {
  const { t } = useTranslation()
  const chosen = findModel([model], selected)?.size
  return (
    <MenuPanel title={model.name} onBack={onBack}>
      <div role='listbox' aria-label={t('modelPicker.sizes', { model: model.name })}>
        {model.sizes.map((size, index) => {
          const reference = sizedReference(model, size)
          const inUse = chosen?.id === size.id
          return (
            <Button
              key={size.id}
              type='button'
              variant='ghost'
              role='option'
              aria-selected={inUse}
              disabled={disabled}
              className='h-auto w-full justify-start gap-2 rounded-md px-2 py-1 text-left hover:bg-primary/10'
              onClick={() => onSelect(reference)}
            >
              <span className='min-w-0 flex-1'>
                <span className='block text-[11px]'>{size.name}</span>
                {(index === 0 || size.downloaded) && (
                  <span className='block text-[9px] text-muted-foreground'>
                    {[
                      index === 0 && t('modelPicker.defaultSize'),
                      size.downloaded && t('modelPicker.downloaded'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </span>
              {inUse && <Check className='size-3.5 shrink-0 text-primary' />}
            </Button>
          )
        })}
      </div>
    </MenuPanel>
  )
}
