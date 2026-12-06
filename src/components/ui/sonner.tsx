import { useRouterState } from "@tanstack/react-router";
import { Toaster as Sonner } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

const Toaster = ({ ...props }: ToasterProps) => {
  const isChatRoute = useRouterState({
    select: (state) => state.location.pathname.startsWith("/chat"),
  });

  return (
    <Sonner
      position="bottom-center"
      duration={2400}
      visibleToasts={3}
      closeButton
      style={{ zIndex: 1000 }}
      offset="calc(env(safe-area-inset-bottom) + 88px)"
      className={`toaster group ${isChatRoute ? "xora-chat-toast" : ""}`}
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
