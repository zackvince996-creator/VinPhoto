import { createFileRoute } from "@tanstack/react-router";
import { VintrackApp } from "@/components/vintrack/vintrack-app";

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  return <VintrackApp />;
}
