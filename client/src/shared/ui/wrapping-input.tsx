import * as React from "react"

import { cn } from "@/shared/lib/cn"
import { inputClass } from "@/shared/ui/input"

/** The heights of `Input`: 36 px, 32 from md up (28 with md:text-xs), 44 for a finger. */
const HEIGHTS = "h-auto py-[5px] pointer-coarse:py-[9px] pointer-coarse:md:py-[11px]"

const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ")

/** Both the field and the copy of its text that sizes it */
const TEXT = "col-start-1 row-start-1 min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]"

/**
 * A text field for one line of text that wraps, and grows, when it doesn't fit its width, so it
 * can always be read in full (places, titles). Line breaks can't be typed or pasted.
 * `plain` leaves out the look of an input.
 */
function WrappingInput({ className, style, value, plain = false, onChange, onKeyDown, ...props }: Omit<React.ComponentProps<"textarea">, "value" | "rows" | "onChange"> & {
  value: string
  plain?: boolean
  onChange: (value: string) => void
}) {
  const shared = cn(!plain && [inputClass, HEIGHTS], TEXT, className)
  return (
    <div className="grid min-w-0">
      {/* As tall as the text, which a textarea by itself is not */}
      <div
        aria-hidden
        data-text={`${value || props.placeholder || ""}\u200b`}
        className={cn(shared, "pointer-events-none invisible before:content-[attr(data-text)]")}
        style={style}
      />
      <textarea
        data-slot="input"
        rows={1}
        enterKeyHint="done"
        {...props}
        value={value}
        onChange={(e) => {
          const field = e.target
          const { value: entered, selectionStart } = field
          const text = oneLine(entered)
          if (text !== entered) {
            // Here, as React would do it with the cursor at the end
            const cursor = oneLine(entered.slice(0, selectionStart)).length
            field.value = text
            field.setSelectionRange(cursor, cursor)
          }
          onChange(text)
        }}
        onKeyDown={(e) => {
          onKeyDown?.(e)
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.defaultPrevented) return
          e.preventDefault()
          // "Done" on a phone's keyboard puts it away
          if (window.matchMedia("(pointer: coarse)").matches) e.currentTarget.blur()
        }}
        className={cn(shared, "block resize-none overflow-hidden")}
        style={style}
      />
    </div>
  )
}

export { WrappingInput }
