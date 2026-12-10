import { createFileRoute } from "@tanstack/react-router";
import { VintrackApp } from "@/components/vintrack/vintrack-app";

export const Route = createFileRoute("/vintrack")({
  component: VintrackApp,
});
