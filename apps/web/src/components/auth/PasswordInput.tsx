import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

export type PasswordInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "type"
>;

/**
 * Password field with its own reveal control.
 *
 * The reveal lives *inside* the field (a trailing slot in the input's own
 * box), so the label, hint and message a form associates with the input keep
 * pointing at the input itself: this component spreads the props it is given
 * — `id`, `aria-invalid`, `aria-describedby` and the rest-field handlers —
 * onto the `<input>`, not onto the wrapper. That is what lets a
 * `<FormControl>` wrapper address the field a reader can actually tab to.
 *
 * The button is `type="button"` so pressing it never submits the form, and it
 * reports state twice over: `aria-pressed` for the current state and a name
 * that says what pressing it will do ("Show password" / "Hide password").
 *
 * Toggling `type` re-renders the same input, so the typed value and the
 * `autoComplete` hint survive the switch. Focus is left where the press put
 * it — except where a browser hands activation back to the page with the
 * input still focused (Safari never moves focus to a clicked button, and some
 * assistive-technology activation does not either); there the input is
 * re-focused after the type change so the caret is not dropped into nowhere.
 */
export const PasswordInput = React.forwardRef<
  HTMLInputElement,
  PasswordInputProps
>(function PasswordInput({ className, disabled, id, ...props }, forwardedRef) {
  const [revealed, setRevealed] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const keepFocus = React.useRef(false);
  const generatedId = React.useId();
  const inputId = id ?? generatedId;

  // Compose the caller's ref (react-hook-form hands one over) with our own,
  // so focus can be restored without stealing the field from the form.
  const setInputRef = React.useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node;
      if (typeof forwardedRef === "function") {
        forwardedRef(node);
      } else if (forwardedRef) {
        forwardedRef.current = node;
      }
    },
    [forwardedRef],
  );

  React.useEffect(() => {
    if (keepFocus.current && inputRef.current) {
      inputRef.current.focus({ preventScroll: true });
    }
    keepFocus.current = false;
  }, [revealed]);

  function toggleReveal() {
    keepFocus.current = document.activeElement === inputRef.current;
    setRevealed((previous) => !previous);
  }

  return (
    <div className="relative min-w-0" data-slot="password-input">
      <input
        {...props}
        ref={setInputRef}
        id={inputId}
        type={revealed ? "text" : "password"}
        disabled={disabled}
        data-slot="input"
        className={cn(
          "flex h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 pr-12 text-base shadow-xs transition-[color,box-shadow] outline-none selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30",
          "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
          "aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
          className,
        )}
      />

      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={disabled}
        id={`${inputId}-reveal`}
        aria-controls={inputId}
        aria-pressed={revealed}
        aria-label={revealed ? "Hide password" : "Show password"}
        onClick={toggleReveal}
        className={cn(
          // 40×40 gives the control a target a thumb can hit; the ghost
          // variant keeps it reading as part of the field rather than a
          // second button beside it.
          "absolute top-1/2 right-1 size-10 -translate-y-1/2 rounded-md text-muted-foreground coarse:right-0",
          "hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
        )}
      >
        {revealed ? (
          <EyeOff className="size-4" aria-hidden="true" />
        ) : (
          <Eye className="size-4" aria-hidden="true" />
        )}
      </Button>
    </div>
  );
});

PasswordInput.displayName = "PasswordInput";
