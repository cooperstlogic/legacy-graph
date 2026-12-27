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
  // Where the cursor goes once text pasted with line breaks shows without them: React, given
  // another text than was entered, puts it at the end
  const cursor = React.useRef<{ field: HTMLTextAreaElement; at: number } | null>(null)
  React.useLayoutEffect(() => {
    cursor.current?.field.setSelectionRange(cursor.current.at, cursor.current.at)
    cursor.current = null
  }, [value])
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
          const { value: entered, selectionStart } = e.target
          const text = oneLine(entered)
          if (text !== entered) cursor.current = { field: e.target, at: oneLine(entered.slice(0, selectionStart)).length }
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
