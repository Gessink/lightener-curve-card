# Lightener Curve Card

[![hacs][hacs-badge]][hacs-url]

A dashboard card that shows the brightness curves of a [Lightener][lightener] light, and lets an admin change them without opening the integration's options dialog.

Lightener turns one brightness into a different brightness for each light it controls. The card draws that as one line per light: Lightener's brightness from 0 to 100 % across, the light's brightness up. A slider previews a Lightener level and shows what each light will do there. Lights with the same curve share one striped line in their colours, so none of them hides behind another.

## Installation

**Settings → Marketplace** → **Add from link** → `https://github.com/Gessink/lightener-curve-card`, category **Dashboard**. Install and reload your browser. The Marketplace registers the resource itself. On Home Assistant 2026.10 or older the same works through HACS → three-dot menu → **Custom repositories**.

Manually: copy `dist/lightener-curve-card.js` to `<config>/www/` and add `/local/lightener-curve-card.js` as a JavaScript module under **Settings → Dashboards → Resources**.

## Usage

```yaml
type: custom:lightener-curve-card
entity: light.living_room
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `entity` | string | required | A light created by Lightener. |
| `name` | string | the light's name | Card title. |
| `icon` | string | `mdi:chart-timeline-variant` | Icon next to the title. |

In the visual editor the entity picker only offers Lightener lights.

## How it behaves

- **The chart** follows Lightener's own rules: 0 → 0 and 100 → 100 always apply, and between the points you set the light changes in a straight line. `80: 100` reaches full brightness at 80 % and stays there; `40: 0` keeps the light off up to 40 %.
- **On/off lights** are drawn as a step: off until the first Lightener level where the curve rises above zero, on from there. They are marked *aan/uit*.
- **The preview** uses the same integer math as Lightener, so the percentages shown are the ones Lightener will send. It starts at the Lightener light's current brightness, or 50 % when it is off. Tapping a light highlights its line.
- **Editing** (pencil icon): drag any point in the chart, which also selects its light, or type the numbers in the fields under the selected light. A tap on the selected light's line adds a point there, ready to drag. *Punt toevoegen* adds one on the current line in the widest gap, so it changes nothing until you move it. Removing all points makes the light follow Lightener one to one.
- **Saving** writes all curves at once and reloads the Lightener light, the same as saving the options dialog. The card then reads the curves back, so what you see is what Lightener stored.
- **Not an admin?** The card says so and shows no curves: Home Assistant only lets admins run an integration's options flow.

## How it reads and writes

Lightener keeps the curves in its config entry, which Home Assistant does not expose to the frontend. The card uses Lightener's options flow instead, through the same REST endpoints the options dialog uses (`/api/config/config_entries/options/flow`):

- **Reading** starts the flow, submits each step with the value Lightener suggests (its current setting), collects those values, and aborts before the last step. Nothing is saved.
- **Saving** starts the flow, sends back the same list of controlled lights, and submits every light's new curve. The last step saves the entry and reloads it.

The card never changes which lights a Lightener controls. If that list changed since the card read it, saving stops and asks you to refresh. Curves are cached for a minute, so switching dashboard views does not start a new flow each time; the refresh icon reads them again.

Tested with Lightener 2.4.0.

## License

MIT

[lightener]: https://github.com/fredck/lightener
[hacs-badge]: https://img.shields.io/badge/HACS-Custom-41BDF5.svg
[hacs-url]: https://github.com/hacs/integration
