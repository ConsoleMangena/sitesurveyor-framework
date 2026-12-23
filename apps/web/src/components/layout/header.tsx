import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

type HeaderProps = React.HTMLAttributes<HTMLElement> & {
  fixed?: boolean;
  ref?: React.Ref<HTMLElement>;
};

/**
 * The app bar, on the Mantis shell's measure: 60px tall, one hairline under
 * it, no elevation and no shadow that appears on scroll. The template's bar is
 * deliberately flat — the border is what separates it from the canvas, and a
 * second cue (a shadow, a blur) would only compete with the cards below.
 *
 * The fold control copies the template's drawer toggle: a 36px square that
 * sits on a filled ground while the drawer is closed and goes transparent once
 * it is open, so the button reads as "there is hidden navigation" only when
 * that is true.
 */
export function Header({ className, fixed, children, ...props }: HeaderProps) {
  const { state, isMobile } = useSidebar();
  const folded = state === "collapsed" && !isMobile;

  return (
    <header
      className={cn(
        "z-50 h-[60px] w-full shrink-0 border-b border-border bg-background",
        fixed && "sticky top-0",
        className,
      )}
      {...props}
    >
      <div className="relative flex h-full w-full items-center gap-2 px-3 sm:gap-3 sm:px-4">
        <SidebarTrigger
          className={cn(
            "size-9 shrink-0 rounded-md border border-transparent text-foreground transition-colors",
            "hover:bg-accent hover:text-accent-foreground",
            folded && "border-border bg-secondary",
          )}
        />
        {children}
      </div>
    </header>
  );
}
