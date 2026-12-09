/**
 * Enhance Prompt — the two values the button draws from.
 *
 * `isOn` mirrors the stored `/enhance` setting so the band redraws the moment
 * it is flipped; `$.store` keeps the same value across sessions.
 */

declare module 'claude-code' {
  interface PluginState {
    'enhance-prompt': {
      /** Whether the button is shown, mirroring the stored setting. */
      isOn: boolean
      /** True while a rewrite is in flight: the button says so and ignores presses. */
      isBusy: boolean
    }
  }
}
