import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 focus-visible:ring-offset-1 active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground shadow-xs hover:bg-primary/90",
        outline: "border border-border bg-card text-foreground shadow-2xs hover:bg-muted/70 hover:border-slate-300",
        secondary: "bg-muted text-foreground hover:bg-slate-200/70",
        success: "bg-emerald-600 text-white shadow-xs hover:bg-emerald-700",
        destructive: "bg-destructive text-white shadow-xs hover:bg-destructive/90",
        ghost: "text-foreground hover:bg-muted",
      },
      size: {
        default: "h-9 px-4 py-2",
        sm: "h-8 px-3 text-xs",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild, ...p }, ref) => {
    const C = asChild ? Slot : "button";
    return <C ref={ref as any} className={cn(buttonVariants({ variant, size }), className)} {...(p as any)} />;
  },
);
Button.displayName = "Button";

export const Card = ({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn("rounded-xl border border-border/90 bg-card shadow-xs", className)}
    {...p}
  />
);

export const CardHeader = ({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex flex-col gap-1 p-5 pb-3", className)} {...p} />
);

export const CardTitle = ({ className, ...p }: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h3 className={cn("font-semibold tracking-tight leading-snug text-foreground", className)} {...p} />
);

export const CardContent = ({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("p-5 pt-2", className)} {...p} />
);

const field =
  "w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 outline-none transition-colors hover:border-slate-300 focus:border-primary/70 focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:bg-muted/50 disabled:opacity-60";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...p }, ref) => <input ref={ref} className={cn(field, className)} {...p} />,
);
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...p }, ref) => <textarea ref={ref} rows={3} className={cn(field, className)} {...p} />,
);
Textarea.displayName = "Textarea";

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, ...p }, ref) => <select ref={ref} className={cn(field, className)} {...p} />,
);
Select.displayName = "Select";

export const Label = ({ className, ...p }: React.LabelHTMLAttributes<HTMLLabelElement>) => (
  <label className={cn("text-sm font-medium text-foreground", className)} {...p} />
);

export function Progress({ value, className }: { value: number; className?: string }) {
  const safe = Math.max(0, Math.min(100, value));
  return (
    <div className={cn("h-2.5 w-full overflow-hidden rounded-full bg-muted", className)}>
      <div
        className="h-full rounded-full bg-primary transition-all duration-300"
        style={{ width: `${safe}%` }}
      />
    </div>
  );
}

const badgeColors: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-700 ring-1 ring-inset ring-slate-200",
  MENUNGGU_VALIDASI: "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200",
  DISETUJUI: "bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200",
  PERLU_REVISI: "bg-rose-50 text-rose-800 ring-1 ring-inset ring-rose-200",
  DIBATALKAN: "bg-slate-100 text-slate-500 ring-1 ring-inset ring-slate-200 line-through",
};

export const StatusBadge = ({ status, label }: { status: string; label: string }) => (
  <span
    className={cn(
      "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
      badgeColors[status] ?? "bg-muted text-foreground ring-1 ring-inset ring-border",
    )}
  >
    {label}
  </span>
);

export const FieldError = ({ errors }: { errors: unknown[] }) => {
  const msg = errors.map((e) => (typeof e === "string" ? e : (e as any)?.message)).filter(Boolean)[0];
  return msg ? <p className="mt-1 text-xs text-destructive">{msg}</p> : null;
};
