import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

type ActionButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "size"> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "md" | "sm" | "icon";
  loading?: boolean;
  children: ReactNode;
};

const variants = {
  primary: "bg-primary text-primary-foreground shadow-sm hover:brightness-105",
  secondary: "border border-border bg-background text-foreground hover:bg-muted",
  ghost: "bg-transparent text-foreground hover:bg-muted",
  danger: "border border-destructive/25 bg-destructive/10 text-destructive hover:bg-destructive/15",
};

export const ActionButton = forwardRef<HTMLButtonElement, ActionButtonProps>(function ActionButton(
  {
    variant = "secondary",
    size = "md",
    loading = false,
    disabled,
    className = "",
    type = "button",
    children,
    ...props
  },
  ref,
) {
  const dimensions =
    size === "icon" ? "size-11 justify-center p-0" : size === "sm" ? "min-h-10 px-3" : "min-h-11 px-4";
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-disabled={disabled || loading || undefined}
      className={[
        "inline-flex items-center gap-2 rounded-xl text-xs font-semibold transition",
        "active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2",
        "disabled:cursor-not-allowed disabled:opacity-50",
        variants[variant],
        dimensions,
        className,
        size === "sm" ? "min-h-10" : "min-h-11",
      ].join(" ")}
    >
      {loading ? <span aria-hidden="true" className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" /> : null}
      {children}
    </button>
  );
});
