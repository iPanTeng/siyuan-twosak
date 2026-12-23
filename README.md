## Two Toolbox

[简体中文](README.zh-CN.md)

Turn any of the eight tools on or off. Go to **Settings → Marketplace → Downloaded** and click the gear next to Two Toolbox.

### Sidebar shortcuts

**Left sidebar** — Press `Shift + [` to hide it. Press again to bring back the last panel you used.

![Hiding the document tree gives the editor more room](guides/compare-left-dock.png)

**Right sidebar** — Press `Shift + ]` to hide or show it.

![The right sidebar with the backlinks panel open and closed](guides/compare-right-dock.png)

Both shortcuts are on by default. To type `{` or `}`, turn off the corresponding shortcut.

### Headings and layout

**Orange and red headings** — Font size and color distinguish heading levels 1–5 in light mode.

![Heading sizes and colors from level 1 to level 5](guides/compare-blue-topaz-headings.png)

**Automatic indentation** — Subheadings and paragraphs line up under their parent headings.

![Subheadings and paragraphs before and after automatic indentation](guides/compare-indent.png)

**Indent a section** — Place the cursor in a heading. Press `Tab` to move the whole section right or `Shift + Tab` to move it left.

![Tab indents Day 1 and leaves Day 2 in place](guides/compare-heading-tab.png)

### Outline and backlinks

**Simplified outline** — Hide numbering and counts, and highlight the section you’re reading.

![The current section highlighted in the outline](guides/compare-outline.png)

**Grouped backlinks** — See references grouped by source note, with each reference marked in red.

![Backlinks before and after grouping by source note](guides/compare-backlinks.png)

### Document tree

**Five-level folder icons** — Icons show each folder’s depth. Follow the vertical lines to find its parent.

![Five levels of folder icons and vertical guides in the document tree](guides/compare-folder-tree.png)

If you use Two Navigator, the default icons follow the background colors you set for folders.

---

Requires SiYuan 3.9.0 or later on desktop or in a desktop browser. The plugin interface is in Simplified Chinese.

### Upgrading to 0.1.23

- Reduced bursts of error messages when Toolbox reads settings after your computer wakes from sleep.
- Improved how Toolbox saves switch settings while SiYuan reconnects.
- Toolbox now remembers your preferred panel in each sidebar more reliably.

### Upgrading from a version earlier than 0.1.22

**All eight switches keep their settings.** Toolbox keeps your old data but doesn’t import manual heading indents or sidebar panel choices. After updating, use `Tab` or `Shift + Tab` to restore your indents and select your preferred panel in each sidebar once.

SiYuan handles sync when plugin data is included in your sync settings. Sidebar panel choices stay on this device.

### License

Individuals and companies may use this plugin at work for free. Modification and free redistribution are permitted with the original copyright notice intact. Selling the plugin or a modified version, integrating it into a paid product or otherwise monetizing the plugin itself requires prior authorization. See [LICENSE](LICENSE) for the full terms.

### Release history

- [v0.1.23](https://github.com/iPanTeng/siyuan-twosak/releases/tag/v0.1.23) — Toolbox now reads and saves settings more reliably after your computer wakes from sleep, with fewer error messages. It also saves switch settings and sidebar preferences more reliably.
- [v0.1.22](https://github.com/iPanTeng/siyuan-twosak/releases/tag/v0.1.22) — Switches respond more smoothly. Heading indents are saved in your workspace, and each sidebar remembers the panel you last selected on this device.
- [v0.1.20](https://github.com/iPanTeng/siyuan-twosak/releases/tag/v0.1.20) · 2026-12-21 — Fixed an occasional timeout when loading settings on first use. Heading indentation is now preserved when you change ports.
