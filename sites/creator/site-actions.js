import { reads } from "./reads.js";

export function registerActions(actions) {
  for (const read of reads) actions.register({ ...read, effect: "read" });
}
