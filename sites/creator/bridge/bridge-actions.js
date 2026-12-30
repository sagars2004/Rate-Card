import { reads } from "../reads.js";
import { agencyOrigin } from "../config.js";

export function registerActions(actions) {
  for (const read of reads) {
    actions.register({ ...read, effect: "read", availability: "bridge", callerOrigins: [agencyOrigin] });
  }
}
