"use strict";

const { Plugin, Setting, showMessage, fetchSyncPost, toggleLeftDock, toggleRightDock } = require("siyuan");

function resolveDock(side, remembered, available) {
    if (remembered && available.includes(remembered)) return remembered;
    const fallback = side === "left" ? "file" : "backlink";
    return available.includes(fallback) ? fallback : undefined;
}

// Only persist model types. Element IDs and order change across restarts.
async function createDockMemory(plugin) {
    const filename = "dock-history.json";
    const types = {};
    let writable = true;
    let queue = Promise.resolve();
    let warned = false;
    const valid = value => typeof value === "string" && value.trim().length > 0 &&
        !/["\\\x00-\x1f]/.test(value);
    const pending = new Map();
    async function read() {
        // The host returns its cached value after a failed getFile. Drop just
        // our cached copy before this serialized read, never the stored file.
        if (plugin.data) delete plugin.data[filename];
        const saved = await plugin.loadData(filename);
        if (saved == null || saved === "") {
            // SiYuan can also return the empty cache on a failed read. Never replace
            // an existing file unless we have actually read and validated it.
            const path = "/data/storage/petal";
            const list = async dir => {
                const result = await fetchSyncPost("/api/file/readDir", { path: dir });
                if (result?.code !== 0 || !Array.isArray(result.data)) throw new Error("无法核对侧栏记录");
                return result.data;
            };
            const exists = (await list(path)).some(item => item.name === plugin.name);
            if (exists && (await list(path + "/" + plugin.name)).some(item => item.name === filename)) {
                throw new Error("侧栏记录存在但未能读取");
            }
        } else {
            if (typeof saved !== "object" || Array.isArray(saved) ||
                Object.entries(saved).some(([key, value]) =>
                    !["left", "right"].includes(key) || !valid(value))) {
                throw new Error("侧栏记录格式无效");
            }
            return saved;
        }
        return {};
    }
    try {
        Object.assign(types, await read());
    } catch (error) {
        writable = false;
        console.error(filename, error);
        showMessage("读取侧栏记录失败，本次只在当前窗口记住面板。", 5000, "error");
    }
    return {
        get: side => types[side],
        flush: () => queue,
        remember(side, type) {
            if (!["left", "right"].includes(side) || !valid(type) || types[side] === type) return;
            types[side] = type;
            if (!writable) return;
            pending.set(side, { type });
            // Different windows may show different panels. Only merge sides
            // actually changed here. Keep failed changes for the next retry.
            const save = async () => {
                if (!pending.size) return;
                const changes = new Map(pending);
                let snapshot;
                try {
                    snapshot = { ...await read() };
                } catch (error) {
                    // No reliable disk baseline for the new side. Keep it
                    // local instead of replaying it over a later peer save.
                    for (const [key, change] of changes) {
                        if (!("base" in change) && pending.get(key) === change) pending.delete(key);
                    }
                    throw error;
                }
                for (const [key, change] of changes) {
                    // A peer may have saved a newer choice since a failed attempt.
                    if ("base" in change && change.base !== snapshot[key]) {
                        if (pending.get(key) === change) pending.delete(key);
                        changes.delete(key);
                        continue;
                    }
                    change.base = snapshot[key];
                    snapshot[key] = change.type;
                }
                if (!changes.size) return;
                const result = await plugin.saveData(filename, snapshot);
                if (result?.code) throw new Error(result.msg || String(result.code));
                for (const [key, value] of changes) {
                    if (pending.get(key) === value) pending.delete(key);
                }
                warned = false;
            };
            queue = queue.then(() => {
                const locks = globalThis.navigator?.locks;
                return locks ? locks.request(plugin.name + ":" + filename, save) : save();
            }).catch(error => {
                console.error(filename, error);
                if (!warned && plugin.active !== null) showMessage("侧栏记录保存失败，重启后可能无法恢复上次的面板。", 5000, "error");
                warned = true;
            });
        },
    };
}

function listenForBracket(code, toggle, memory) {
    const left = code === "BracketLeft";
    const side = left ? "left" : "right";
    const getDock = () => window.siyuan?.layout?.[side + "Dock"];
    const buttons = () => Array.from(getDock()?.elements || [])
        .flatMap(group => Array.from(group.querySelectorAll(".dock__item[data-type]")));
    const active = el => el.classList.contains("dock__item--active");

    function rememberActive(records = []) {
        const dock = getDock();
        if (!dock || dock.panelVisible === false) return;
        const open = buttons().filter(active);
        if (!open.length) return;
        // In a split dock the last opened tab can be in either half.
        const changed = records.filter(r => r.type === "attributes" && open.includes(r.target)
            && !(r.oldValue || "").split(/\s+/).includes("dock__item--active")).pop();
        const current = changed?.target ||
            open.find(el => el.classList.contains("dock__item--activefocus")) ||
            open.find(el => el.dataset.type === memory.get(side)) || open[0];
        memory.remember(side, current.dataset.type);
    }

    const observer = new MutationObserver(rememberActive);
    let observed;
    function bind() {
        const root = document.getElementById(left ? "dockLeft" : "dockRight");
        if (!root || root === observed) return;
        observer.disconnect();
        observed = root;
        observer.observe(root, { subtree: true, childList: true, attributes: true,
            attributeFilter: ["class"], attributeOldValue: true });
        rememberActive();
    }
    bind();
    const ready = () => { bind(); rememberActive(); };
    window.addEventListener("twosak-layout-ready", ready);

    function switchPanel() {
        bind();
        const dock = getDock();
        if (typeof dock?.hasActive !== "function" || typeof dock.toggleModel !== "function" || dock.hasActive()) {
            rememberActive();
            toggle();
            return;
        }
        const available = buttons().filter(el => el.isConnected &&
            el.getAttribute("aria-disabled") !== "true" && !el.classList.contains("fn__none"))
            .map(el => el.dataset.type).filter(type => type && !/["\\\x00-\x1f]/.test(type));
        const type = resolveDock(side, memory.get(side), available);
        if (!type) {
            showMessage(left ? "左侧没有可恢复的面板。" : "右侧没有可恢复的面板。", 3000);
            return;
        }
        dock.toggleModel(type);
        rememberActive();
    }
    const selector = left ? ".layout__dockl" : ".layout__dockr";
    const margin = left ? "marginLeft" : "marginRight";
    let motion;

    function stop() {
        if (!motion) return;
        const { panel, animation } = motion;
        motion = null;
        animation.cancel();
        panel.removeAttribute("data-twosak-dock-slide");
    }

    function slide() {
        const panel = document.querySelector(selector);
        if (!panel?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            stop();
            switchPanel();
            return;
        }
        // 先记住当前滑到的位置，再让思源按原来的方式切换和保存面板。
        const previous = motion?.panel === panel ? parseFloat(getComputedStyle(panel)[margin]) : null;
        stop();
        const wasHidden = panel.classList.contains("fn__none") || !panel.offsetWidth;
        switchPanel();
        const hidden = panel.classList.contains("fn__none");
        if (hidden === wasHidden || !panel.isConnected) return;

        panel.dataset.twosakDockSlide = hidden ? "out" : "in";
        const style = getComputedStyle(panel);
        const width = panel.offsetWidth;
        if (!width || ["absolute", "fixed"].includes(style.position)) {
            panel.removeAttribute("data-twosak-dock-slide");
            return;
        }
        // 只改变占用的空间，面板内的文字在滑动时不重新换行。
        const open = parseFloat(style[margin]) || 0;
        const closed = -width - (parseFloat(left ? style.marginRight : style.marginLeft) || 0);
        const from = previous ?? (hidden ? open : closed);
        const to = hidden ? closed : open;
        const animation = panel.animate([{ [margin]: from + "px" }, { [margin]: to + "px" }], {
            duration: 150 * Math.min(1, Math.abs(to - from) / Math.max(1, open - closed)),
            easing: "cubic-bezier(.3,.1,.25,1)",
            fill: "both",
        });
        motion = { panel, animation };
        animation.onfinish = animation.oncancel = () => {
            if (motion?.animation === animation) stop();
        };
    }

    function onKeyDown(event) {
        if (event.code !== code || !event.shiftKey || event.ctrlKey || event.altKey ||
            event.metaKey || event.isComposing || event.defaultPrevented) {
            return;
        }
        if (event.target instanceof Element &&
            event.target.closest('input, textarea, select, dialog, [role="dialog"], .b3-dialog, .config-keymap__record')) {
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) {
            slide();
        }
    }

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
        observer.disconnect();
        window.removeEventListener("twosak-layout-ready", ready);
        window.removeEventListener("keydown", onKeyDown, true);
        stop();
    };
}

function styleToggle(name) {
    const attribute = "data-twosak-" + name;
    return () => {
        const root = document.documentElement;
        root.setAttribute(attribute, "");
        return () => root.removeAttribute(attribute);
    };
}

// 每项功能使用稳定的 id 保存开关。启用时注册行为，返回关闭时的清理函数。
const features = [
    {
        id: "left-dock",
        title: "左侧栏快捷键",
        shortcut: "Shift + [",
        description: "收起左侧栏，再按一次回到上次打开的面板。",
        guide: {
            title: "左侧文档树如何收起",
            examples: [{ image: "compare-left-dock", caption: "收起左侧文档树，正文变宽" }],
            tip: "没有记录时打开文档树。即使点掉最后一个面板，重启后也能找回。编辑正文时，若要输入 <kbd>{</kbd>，请暂时关闭这一项。",
        },
        defaultEnabled: true,
        enable: plugin => listenForBracket("BracketLeft", toggleLeftDock, plugin.dockMemory),
    },
    {
        id: "right-dock",
        title: "右侧栏快捷键",
        shortcut: "Shift + ]",
        description: "收起右侧栏，再按一次回到上次打开的面板。",
        guide: {
            title: "右侧反链面板如何收起",
            examples: [{ image: "compare-right-dock", caption: "收起右侧反链面板，正文变宽" }],
            tip: "没有记录时打开反向链接。即使点掉最后一个面板，重启后也能找回。编辑正文时，若要输入 <kbd>}</kbd>，请暂时关闭这一项。",
        },
        defaultEnabled: true,
        enable: plugin => listenForBracket("BracketRight", toggleRightDock, plugin.dockMemory),
    },
    {
        id: "wolai-backlinks",
        title: "简洁反链整理",
        description: "把鼠标停在引用次数上，看看哪些笔记引用了这段话。",
        guide: {
            title: "整理前后能看到哪些内容",
            examples: [{ image: "compare-backlinks", caption: "隐藏路径，按来源分组并用红字标出引用" }],
            tip: "浮窗跟随思源的「浮窗触发方式」。选了组合键时，按住 Ctrl（Mac 用 ⌘）再悬停。选了不触发时，改用右侧反向链接面板。点箭头可折叠分组。",
        },
        defaultEnabled: false,
        enable: styleToggle("backlinks"),
    },
    {
        id: "blue-topaz-headings",
        title: "橙红色渐变标题",
        description: "用字号和颜色深浅区分标题层级，仅在浅色模式下生效。",
        guide: {
            title: "正文里的标题层次",
            examples: [{ image: "compare-blue-topaz-headings", caption: "沿用主题的标题样式，一级标题带横线，子标题逐级变小" }],
            tip: "只调整显示样式，保留正文里的手动高亮。深色模式沿用当前主题。",
        },
        defaultEnabled: false,
        enable: styleToggle("headings"),
    },
    {
        id: "wolai-indent",
        title: "标题层级缩进",
        description: "子标题和正文自动缩进一层，看清每段属于哪个标题。",
        guide: {
            title: "正文和子标题如何对齐",
            examples: [{ image: "compare-indent", caption: "标题和正文靠左排列，子标题和正文右移一层" }],
            tip: "每层缩进 24 像素。保留列表层级和手动留白，不改变标题级别。",
        },
        defaultEnabled: false,
        enable: styleToggle("indent"),
    },
    {
        id: "heading-tab",
        title: "标题 Tab 缩进",
        description: "光标放在标题里，按 Tab 整节右移，按 Shift + Tab 左移。",
        guide: {
            title: "只移动「第一天」这一节",
            examples: [{ image: "compare-heading-tab", caption: "按 Tab 将第一天的标题和正文一起右移，第二天保持原位" }],
            tip: "每次移动 24 像素。只处理当前已加载的内容，选中文字时跳过。偏移保存在本机，关闭后隐藏，再开启时恢复。用反向按键撤回。",
        },
        defaultEnabled: false,
        enable: enableHeadingTab,
    },
    {
        id: "wolai-outline",
        title: "简洁风格大纲",
        description: "隐藏编号和计数，标出你正在读的章节。",
        guide: {
            title: "在大纲里定位当前标题",
            examples: [{ image: "compare-outline", caption: "显示标题级别和计数，当前标题带红线和浅红底色" }],
            tip: "在大纲面板点击标题跳转，点击左侧三角展开或折叠。与「橙红色渐变标题」一起使用时，大纲以这里的选中颜色为准。",
        },
        defaultEnabled: false,
        enable: styleToggle("outline"),
    },
    {
        id: "folder-tree",
        title: "五级目录图标",
        description: "看图标分层级，顺着竖线找上级。在 Two Navigator 里设置背景色，图标会跟着变色。",
        guide: {
            title: "区分父文档和末级文档",
            examples: [{ image: "compare-folder-tree", caption: "文档使用默认图标，图标随层级变化，竖线标出归属" }],
            tip: "在 Two Navigator 里右键笔记本或文档，选「外观设置 → 背景」。默认图标跟随自己的背景，没设就跟随最近设过背景的上级。文字和自定义图标不变。",
        },
        defaultEnabled: false,
        enable: styleToggle("tree"),
    },
];

const settingGroups = [
    {
        title: "侧栏快捷键",
        icon: "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2M8 4v16M16 4v16",
        ids: ["left-dock", "right-dock"],
    },
    {
        title: "标题与排版",
        icon: "M3 8V4h14v4M10 4v16M6 20h8M15 12h7M18.5 12v8",
        ids: ["blue-topaz-headings", "wolai-indent", "heading-tab"],
    },
    {
        title: "大纲与反链",
        icon: "M3 4h7v5H3zM6 9v10h5M6 13h5M14 13h7M14 19h7M14 6h7",
        ids: ["wolai-outline", "wolai-backlinks"],
    },
    {
        title: "文档树",
        icon: "M2 7V5q0-1 2-1h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM2 10h20",
        ids: ["folder-tree"],
    },
];

function settingIcon(path, size = 20) {
    return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24"
        fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
        stroke-linejoin="round"><path d="${path}"/></svg>`;
}

function renderGuide({ id, guide }) {
    if (!guide) return "";
    const figures = guide.examples.map(({ image, label, caption }) => {
        const preview = `twosak-${id}-${image}`;
        const picture = `<img src="/plugins/siyuan-twosak/guides/${image}.png" alt="${caption}" loading="lazy" draggable="false">`;
        return `<figure>
            <button type="button" popovertarget="${preview}" aria-label="放大查看${caption}">${picture}</button>
            ${label ? `<figcaption><strong>${label}</strong>${caption}</figcaption>` : ""}
            <div class="twosak-preview" id="${preview}" popover>
                <button type="button" popovertarget="${preview}" popovertargetaction="hide" aria-label="收起大图">${picture}</button>
            </div>
        </figure>`;
    }).join("");
    return `<div class="twosak-guide" id="twosak-guide-${id}" hidden>
        <div class="twosak-pair">${figures}</div>
        <div class="twosak-tip">${guide.tip}</div>
    </div>`;
}

function settingRow(feature, input) {
    const row = document.createElement("div");
    row.className = "twosak-row";
    const { title, description, shortcut, guide } = feature;
    row.innerHTML = `
        <label class="twosak-label" for="${input.id}">
            <span class="twosak-name">${title}${shortcut ? `<kbd>${shortcut}</kbd>` : ""}</span>
            <span class="twosak-description" id="${input.id}-desc">${description}</span>
        </label>
        <div class="twosak-control"></div>`;
    const control = row.querySelector(".twosak-control");
    if (guide) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "twosak-example";
        button.innerHTML = settingIcon("M4 3h16q1 0 1 1v16q0 1-1 1H4q-1 0-1-1V4q0-1 1-1M3 17l5-5 4 4 4-6 5 6M8 7a1.2 1.2 0 1 0 .1 0", 15) + "<span>看图例</span>";
        button.title = guide.title;
        row.insertAdjacentHTML("beforeend", renderGuide(feature));
        const panel = row.querySelector(".twosak-guide");
        button.setAttribute("aria-controls", panel.id);
        button.setAttribute("aria-expanded", "false");
        button.setAttribute("aria-label", "看图例 · " + title);
        button.addEventListener("click", () => {
            panel.hidden = !panel.hidden;
            const text = panel.hidden ? "看图例" : "收起图例";
            button.querySelector("span").textContent = text;
            button.setAttribute("aria-label", text + " · " + title);
            button.setAttribute("aria-expanded", String(!panel.hidden));
        });
        control.append(button);
    }
    input.setAttribute("aria-describedby", input.id + "-desc");
    control.append(input);
    return row;
}

function buildSettings(controls) {
    const root = document.createElement("div");
    root.className = "twosak-settings";
    for (const group of settingGroups) {
        const section = document.createElement("details");
        section.className = "twosak-group";
        section.open = true;
        section.innerHTML = `<summary>${settingIcon(group.icon)}${group.title}
            ${settingIcon("M6 9l6 6 6-6", 17)}</summary><div class="twosak-list"></div>`;
        const list = section.querySelector(".twosak-list");
        for (const id of group.ids) {
            const { feature, input } = controls.get(id);
            list.append(settingRow(feature, input));
        }
        root.append(section);
    }
    return root;
}

module.exports = class SiYuanToolbox extends Plugin {
    async onload() {
        this.active = new Map();
        this.setting = new Setting({ width: "min(760px, 94vw)", height: "min(90vh, 968px)" });
        this.dockHistory = createDockMemory(this);
        const controls = this.controls = new Map();
        const pending = features.map(feature => {
            const input = document.createElement("input");
            input.id = "twosak-" + feature.id;
            input.type = "checkbox";
            input.className = "b3-switch";
            input.setAttribute("aria-label", feature.title);
            input.disabled = true;
            controls.set(feature.id, { feature, input });
            return this.setupFeature(feature, input);
        });
        // 复用已绑定读写逻辑的开关，重开窗口时仅重建分组和图例。
        this.setting.addItem({
            title: "",
            direction: "row",
            createActionElement: () => buildSettings(controls),
        });
        await Promise.all(pending);
    }

    onLayoutReady() {
        window.dispatchEvent(new Event("twosak-layout-ready"));
    }

    // SiYuan otherwise reloads the entire plugin on a peer's save. A reload
    // would publish this window's open panels back to the other window.
    async onDataChanged() {
        if (!this.active) return;
        const refresh = this.refresh = {};
        await Promise.all(Array.from(this.controls.values(), async control => {
            const { feature, input, revision } = control;
            if (input.disabled) return;
            try {
                const saved = await this.loadData(feature.id + ".json");
                if (!this.active || refresh !== this.refresh || input.disabled || revision !== control.revision) return;
                const enabled = saved === "" || saved == null ? feature.defaultEnabled : saved.enabled;
                if (typeof enabled !== "boolean") throw new Error("开关配置格式无效");
                this.setEnabled(feature, enabled);
                input.checked = enabled;
            } catch (error) {
                console.error(feature.id, error);
            }
        }));
    }

    async setupFeature(feature, input) {
        const file = feature.id + ".json";

        try {
            const saved = await this.loadData(file);
            if (feature.id === "left-dock" || feature.id === "right-dock") {
                this.dockMemory = await this.dockHistory;
            }
            if (!this.active) return;
            const enabled = saved === "" || saved == null ? feature.defaultEnabled : saved.enabled;
            if (typeof enabled !== "boolean") throw new Error("开关配置格式无效");
            this.setEnabled(feature, enabled);
            input.checked = enabled;
            input.disabled = false;
        } catch (error) {
            console.error(feature.id, error);
            if (this.active) showMessage(feature.title + "加载失败，请检查插件配置。", 5000, "error");
            return;
        }

        input.addEventListener("change", async () => {
            if (!this.active) return;
            this.controls.get(feature.id).revision = {};
            const previous = this.active.has(feature.id);
            input.disabled = true;
            try {
                this.setEnabled(feature, input.checked);
                const result = await this.saveData(file, { enabled: input.checked });
                if (result?.code) throw new Error(result.msg || String(result.code));
            } catch (error) {
                console.error(feature.id, error);
                if (!this.active) return;
                this.setEnabled(feature, previous);
                input.checked = previous;
                showMessage(feature.title + "更改失败，已恢复原设置。", 5000, "error");
            } finally {
                input.disabled = false;
            }
        });
    }

    setEnabled(feature, enabled) {
        if (this.active.has(feature.id) === enabled) return;
        if (enabled) {
            this.active.set(feature.id, feature.enable(this));
        } else {
            this.active.get(feature.id)();
            this.active.delete(feature.id);
        }
    }

    onunload() {
        this.setting.close();
        for (const disable of this.active.values()) disable();
        this.active = null;
        return this.dockMemory?.flush();
    }
};

// 标题的手动偏移只存本机，动态样式和监听器随开关一起释放。
function enableHeadingTab() {
    const editor = ".protyle-content > .protyle-wysiwyg";
    const skip =
        ".sy__backlink,.block__popover,.protyle-wysiwyg__embed,.av,.search__preview,.b3-dialog,.protyle-preview,.protyle-wysiwyg--readonly";
    const heading = '[data-type="NodeHeading"][data-node-id]';
    const valid = (id) => /^\d{14}-[a-z0-9]{7}$/.test(id || "");
    const step = 24;
    const storeKey = "siyuan-twosak:heading-tab:v1";
    const changes = new Map();
    let warning = false;
    try {
        const obj = JSON.parse(localStorage.getItem(storeKey) || "{}");
        for (const [id, offset] of Object.entries(obj)) {
            if (valid(id) && Number.isInteger(offset) && offset && Math.abs(offset) <= 32) changes.set(id, offset);
        }
    } catch {
        warning = true;
    }

    const excludedBlocks = skip
        .split(",")
        .map((selector) => selector + " *")
        .join(",");
    const style = document.createElement("style");
    const nonce = document.querySelector("style[nonce], script[nonce]")?.nonce;
    if (nonce) style.nonce = nonce;
    style.id = "twosak-heading-tab-style";
    document.head.append(style);
    let frame = 0;
    function save() {
        try {
            if (changes.size) localStorage.setItem(storeKey, JSON.stringify(Object.fromEntries(changes)));
            else localStorage.removeItem(storeKey);
        } catch {
            warning = true;
        }
        if (warning) showMessage("当前窗口内有效，本机存储不可用", 1400);
    }

    function inScope(h) {
        const parent = h.parentElement;
        return Boolean(
            h.closest(editor) &&
            !h.closest(skip + ",.li,.table,.bq,.protyle-wysiwyg .protyle-wysiwyg") &&
            (parent.matches(editor) || parent.matches('.sb[data-sb-layout="row"]')),
        );
    }

    // 以未叠加手动偏移时的缩进判断分界，避免连续按键把相邻章节带走。
    function headingInfo(h) {
        const cs = getComputedStyle(h);
        const level = Number((h.dataset.subtype || [...h.classList].find((v) => /^h[1-6]$/.test(v)) || "h1")[1]);
        const imported =
            h.hasAttribute("custom-wolai-parent") ||
            h.hasAttribute("custom-wolai-id") ||
            cs.getPropertyValue("--wl-native-indent").trim() === "0px" ||
            h.style.marginLeft !== "";
        return { level, imported, left: parseFloat(cs.marginLeft) || 0 };
    }
    function boundary(first, next) {
        if (next.imported) return next.left <= first.left;
        return next.level <= first.level;
    }
    function sectionBlocks(head) {
        const first = headingInfo(head);
        const list = [head];
        for (let x = head.nextElementSibling; x; x = x.nextElementSibling) {
            if (!valid(x.dataset.nodeId)) continue;
            if (x.matches(heading) && boundary(first, headingInfo(x))) break;
            list.push(x);
        }
        return list;
    }

    // 对所有打开的编辑器使用同一份按块 ID 生成的样式，编辑器节点不加属性。
    function render() {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        if (!changes.size) {
            style.textContent = "";
            return;
        }
        const offsets = new Map(),
            heads = new Map();
        for (const root of document.querySelectorAll(editor)) {
            if (root.closest(skip)) continue;
            for (const h of root.querySelectorAll(heading)) {
                const id = h.dataset.nodeId;
                if (!changes.has(id) || !inScope(h)) continue;
                const list = heads.get(id) || [];
                list.push(h);
                heads.set(id, list);
            }
        }
        style.disabled = true;
        try {
            for (const [id, copies] of heads) {
                const unique = new Map();
                for (const h of copies) {
                    for (const block of sectionBlocks(h)) unique.set(block.dataset.nodeId, block);
                }
                for (const [key, block] of unique) {
                    const rec = offsets.get(key) || { block, delta: 0 };
                    rec.delta += changes.get(id) * step;
                    offsets.set(key, rec);
                }
            }
            const rules = [];
            for (const [id, { block, delta }] of offsets) {
                if (!delta) continue;
                const left = Math.max(0, (parseFloat(getComputedStyle(block).marginLeft) || 0) + delta);
                rules.push(
                    editor +
                        ' [data-node-id="' +
                        id +
                        '"][data-node-id][data-type]:not(:where(' +
                        excludedBlocks +
                        ")){margin-left:" +
                        left +
                        "px !important}",
                );
            }
            const css = rules.join("\n");
            if (style.textContent !== css) style.textContent = css;
        } finally {
            style.disabled = false;
        }
    }

    function keydown(e) {
        if (
            e.key !== "Tab" ||
            e.altKey ||
            e.ctrlKey ||
            e.metaKey ||
            e.isComposing ||
            e.keyCode === 229 ||
            e.defaultPrevented ||
            !(e.target instanceof Element)
        )
            return;
        if (e.target.closest('input,textarea,select,button,[role="textbox"]:not([contenteditable="true"])'))
            return;
        const sel = window.getSelection();
        if (!sel?.rangeCount || !sel.isCollapsed) return;
        const node = sel.anchorNode;
        const anchor = node.nodeType === 1 ? node : node.parentElement;
        const h = anchor?.closest(heading);
        if (!h || !valid(h.dataset.nodeId) || !anchor.isContentEditable || !inScope(h)) return;
        const root = h.closest(editor);
        if (
            !root.contains(e.target) ||
            root.querySelector(".protyle-wysiwyg--select") ||
            anchor.closest(
                '.protyle-attr,.protyle-action,.render-node,[contenteditable="false"] [contenteditable="false"]',
            ) ||
            window.siyuan?.config?.readonly ||
            window.siyuan?.config?.editor?.readOnly
        )
            return;
        if (
            [
                ...document.querySelectorAll(
                    "#commonMenu:not(.fn__none),.protyle-hint:not(.fn__none),.protyle-util:not(.fn__none)",
                ),
            ].some((x) => x.getClientRects().length)
        )
            return;
        const id = h.dataset.nodeId;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.repeat) return;
        const current = parseFloat(getComputedStyle(h).marginLeft) || 0;
        if (e.shiftKey && current < 0.5) {
            showMessage("标题已顶格", 1400);
            return;
        }
        const value = (changes.get(id) || 0) + (e.shiftKey ? -1 : 1);
        if (Math.abs(value) > 32 || (!e.shiftKey && h.clientWidth < 144)) {
            showMessage("已到缩进边界", 1400);
            return;
        }
        if (value) changes.set(id, value);
        else changes.delete(id);
        render();
        save();
    }

    function schedule() {
        if (changes.size && !frame) frame = requestAnimationFrame(render);
    }
    const watcher = new MutationObserver((records) => {
        if (!changes.size || frame) return;
        for (const m of records) {
            if (m.type === "attributes") {
                if (
                    m.target === document.documentElement ||
                    m.target.matches(heading) ||
                    m.target.matches(".protyle-wysiwyg")
                ) {
                    schedule();
                    return;
                }
            } else if (
                [...m.addedNodes, ...m.removedNodes].some(
                    (n) =>
                        n.nodeType === 1 &&
                        (n.matches("[data-node-id],.protyle-wysiwyg,.protyle-content") ||
                            n.querySelector('.protyle-wysiwyg,[data-type="NodeHeading"]')),
                )
            ) {
                schedule();
                return;
            }
        }
    });

    watcher.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: [
            "data-subtype",
            "fold",
            "data-node-id",
            "data-twosak-indent",
            "data-twosak-headings",
            "data-theme-mode",
        ],
    });
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
        watcher.disconnect();
        window.removeEventListener("keydown", keydown, true);
        window.removeEventListener("resize", schedule);
        cancelAnimationFrame(frame);
        style.remove();
    };
}
