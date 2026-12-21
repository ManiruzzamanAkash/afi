import type { AfiBridge } from "../shared/types";

declare global {
  interface Window {
    afi: AfiBridge;
  }
}
