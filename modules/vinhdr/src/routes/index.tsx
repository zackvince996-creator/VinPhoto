import { createFileRoute } from "@tanstack/react-router";

import { HdrStudio } from "@/components/hdr-studio";

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  return <HdrStudio />;
}
