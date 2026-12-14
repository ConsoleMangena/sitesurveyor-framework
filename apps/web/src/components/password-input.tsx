import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

export type PasswordInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "type"
> & {
  ref?: React.Ref<HTMLInputElement>;
};

export const PasswordInput = React.forwardRef<HTMLInputElement, PasswordInputProps>(
  ({ className, disabled, id: providedId, ...props }, ref) => {
    const [showPassword, setShowPassword] = React.useState(false);
    const inputId = React.useId();
    const revealId = `${providedId ?? inputId}-reveal`;

    return (
      <div className={cn("relative min-w-0 rounded-md", className)}>
        <input
          type={showPassword ? "text" : "password"}
          className="flex h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 pr-12 text-base shadow-xs transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-50 md:pr-10 md:text-sm dark:bg-input/30"
          ref={ref}
          disabled={disabled}
          {...props}
          id={providedId ?? inputId}
        />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          disabled={disabled}
          id={revealId}
          aria-controls={providedId ?? inputId}
          aria-pressed={showPassword}
          className="absolute right-1 top-1/2 h-9 w-9 -translate-y-1/2 rounded-md text-muted-foreground coarse:right-0 md:h-8 md:w-8"
          onClick={() => setShowPassword((prev) => !prev)}
        >
          {showPassword ? <Eye size={16} /> : <EyeOff size={16} />}
          <span className="sr-only">
            {showPassword ? "Hide password" : "Show password"}
          </span>
        </Button>
      </div>
    );
  },
);

PasswordInput.displayName = "PasswordInput";

