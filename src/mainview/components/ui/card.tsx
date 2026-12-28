import * as React from "react";
import { cn } from "@/lib/utils";

export const Card = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => {  return (
    <div
      ref={ref}
      className={cn(
        "ds-card rounded-2xl border border-border/50 bg-card text-card-foreground",
        className,
      )}
      {...props}
    />
  ); },
);
Card.displayName = "Card";

export const CardHeader = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => {  return (
    <div ref={ref} className={cn("flex flex-col space-y-1.5 p-4", className)} {...props} />
  ); },
);
CardHeader.displayName = "CardHeader";

export const CardTitle = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => {  return (
    <div
      ref={ref}
      className={cn("font-semibold leading-snug tracking-tight", className)}
      {...props}
    />
  ); },
);
CardTitle.displayName = "CardTitle";

export const CardContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => {  return (
    <div ref={ref} className={cn("p-4 pt-0", className)} {...props} />
  ); },
);
CardContent.displayName = "CardContent";
