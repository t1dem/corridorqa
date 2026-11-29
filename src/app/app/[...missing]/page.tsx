import { notFound } from "next/navigation";

// Unknown /app/* addresses get the workspace's not-found inside the shell, not the site-wide 404.
export default function MissingPage() {
  notFound();
}
