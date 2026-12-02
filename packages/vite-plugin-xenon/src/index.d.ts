import type { Plugin } from "vite";

export interface XenonOptions {
  /**
   * A folder containing `xenon.json`, or the project file itself.
   * Defaults to Vite's root directory.
   */
  project?: string;
}

export default function xenon(options?: XenonOptions): Plugin;
