# Two Toolbox ｜2号工具箱

[简体中文](README.zh-CN.md)

Two Toolbox is a SiYuan plugin for sidebar shortcuts, heading and paragraph indentation, outline highlighting, backlinks and document tree customization. Turn each feature on or off independently.

## Sidebar shortcuts

**Toggle the left sidebar** with <kbd>Shift + [</kbd> to hide the document tree and give the editor more room. Press the shortcut again to bring it back.

![SiYuan editor width with the document tree open and closed](guides/compare-left-dock.png)

**Toggle the right sidebar** with <kbd>Shift + ]</kbd> to hide or show the outline or backlinks panel.

![Backlinks panel before and after hiding the right sidebar](guides/compare-right-dock.png)

## Heading and paragraph indentation

**Indent a section with Tab.** Place the cursor in a heading and press <kbd>Tab</kbd> to shift the section to the right. Press <kbd>Shift + Tab</kbd> to move it back.

![The first section moves right while the next section stays in place](guides/compare-heading-tab.png)

**Automatic indentation.** Subheadings and paragraphs line up under their parent headings. The original heading levels and text stay intact.

![Subheadings and body text indented by heading level](guides/compare-indent.png)

**Color headings by level.** Headings from H1 to H5 get progressively smaller and lighter in a red-orange palette. This feature works in light mode only.

![Heading sizes and colors from H1 to H5 in light mode](guides/compare-blue-topaz-headings.png)

## Outline highlighting and grouped backlinks

**Highlight the current section.** The outline hides numbering and counts and highlights the current heading in pale red.

![Current section highlighted in the SiYuan outline](guides/compare-outline.png)

**Group backlinks by source note.** Click the reference count beside a paragraph to see which notes cite it. The referenced text appears in red.

![Backlinks grouped by source note with block references highlighted](guides/compare-backlinks.png)

## Document tree and notebook colors

**Folder icons and indent guides.** Distinct icons mark five folder levels. Follow the vertical lines to find a folder’s parent.

![Five folder levels and vertical guides in the document tree](guides/compare-folder-tree.png)

**Automatic notebook colors.** Each notebook keeps its assigned color when you rename or reorder it. Two Navigator uses the same palette.

![Notebook icons and background colors in the SiYuan document tree](guides/compare-notebook-colors.png)

## Settings

Open the gear next to Two Toolbox in the downloaded plugins list. Only the two sidebar shortcuts are enabled by default.

- Open each sidebar panel once before using its shortcut. Disable the corresponding shortcut if you need to type <code>{</code> or <code>}</code>.
- Each Tab adjustment moves the section by 24 pixels. It applies to loaded blocks in the same editor area. These display settings are stored locally.
- Disable other editions of Two Toolbox and overlapping snippets to avoid shortcut or style conflicts.

## Installation

Requires SiYuan 3.9.0 or later on desktop or in a desktop browser. The plugin interface is in Simplified Chinese.

Install from the SiYuan community marketplace. For manual installation, extract the contents of `package.zip` directly into `data/plugins/siyuan-twosak/` inside your workspace. Restart SiYuan and enable Two Toolbox in the downloaded plugins list.

## License

Individuals and companies may use this plugin at work for free. Modification and free redistribution are permitted with the original copyright notice intact. Selling the plugin or a modified version, integrating it into a paid product or otherwise monetizing the plugin itself requires prior authorization. See [LICENSE](LICENSE) for the full terms.
