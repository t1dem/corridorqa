import { codeFromRepo } from "@celo/attribution-tags";
import { REPO_SLUG } from "./celo-config";

export function getExpectedRepoTag(): string {
  return codeFromRepo(REPO_SLUG);
}
