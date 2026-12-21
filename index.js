"use strict";

const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const own=(obj,key)=>Object.prototype.hasOwnProperty.call(obj,key)
const ident=x=>typeof x==='string'&&/^\d{14}-[a-z0-9]{7}$/.test(x)
function equal(a,b){
  if(a===b)return true
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false
  const keys=Object.keys(a)
  return keys.length===Object.keys(b).length&&keys.every(k=>own(b,k)&&equal(a[k],b[k]))
}
function writable(host){
  // SiYuan 3.9 may omit role on the desktop. Never infer access from a missing write flag.
  return host?.config?.readonly===false&&!host.isPublish&&[host,host.config].every(part=>
    !own(part,'role')||['admin','administrator'].includes(part.role))
}
function deadline(p,ms=3000){
  let timer
  return Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('请求超时')),ms)})])
    .finally(()=>clearTimeout(timer))
}

// A filtered response, invalid document or permission error is not an absent file.
async function inspectFile(path,send=globalThis.fetch,active=()=>true){
  const post=(url,name)=>send('/api/file/'+url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({path:name}),redirect:'error'})
  const res=await post('getFile',path)
  const data=await res.json()
  if(res.status===200&&object(data)&&!(own(data,'code')&&own(data,'msg')))return data
  if(res.status!==202||data?.code!==404)throw Error('文件读取失败')
  const cut=path.lastIndexOf('/'),name=path.slice(cut+1)
  if(!active())throw Error('核对已过期')
  const listing=await post('readDir',path.slice(0,cut)),body=await listing.json()
  if(listing.ok&&body?.code===0&&Array.isArray(body.data)&&body.data.every(f=>typeof f?.name==='string'&&f.name!==name))return undefined
  throw Error('不能确认文件缺失')
}

// Tokens are local only. A different tab, workspace or connection cannot inherit a queued action.
function createSession({win=globalThis.window,appId,canWrite,onRefresh=()=>{},onDisconnect=()=>{}}){
  const host=win?.siyuan,path=host?.config?.system?.workspaceDir,app=appId()
  let live=true,offline=false,networkDown=false,stamp=1,timer,socket=host?.ws?.ws
  const same=()=>live&&host===win?.siyuan&&path===host?.config?.system?.workspaceDir&&app===appId()
  const connected=()=>!networkDown&&!offline&&socket===host?.ws?.ws&&(socket?socket.readyState===1:!!path)
  const valid=(token=stamp)=>token===stamp&&same()&&connected()
  const writableNow=token=>valid(token)&&!!app&&canWrite()
  function disconnect(){
    if(!live||offline)return
    offline=true;stamp++;onDisconnect()
    if(socket&&!networkDown)timer=setTimeout(restore,750)
  }
  function restore(){
    if(!same()||networkDown)return
    clearTimeout(timer)
    const current=host?.ws?.ws
    if((current||socket)&&current?.readyState!==1){timer=setTimeout(restore,750);return}
    socket?.removeEventListener?.('close',disconnect)
    socket=current;socket?.addEventListener?.('close',disconnect)
    if(offline){stamp++;offline=false}
    onRefresh()
  }
  function focus(){
    if(!same())return
    if(!connected()){disconnect();restore()}
    else onRefresh()
  }
  socket?.addEventListener?.('close',disconnect)
  const hooks={focus,offline(){networkDown=true;clearTimeout(timer);disconnect()},
    online(){networkDown=false;focus()}}
  if(socket&&socket.readyState!==1){offline=true;timer=setTimeout(restore,750)}
  for(const [k,fn] of Object.entries(hooks))win?.addEventListener?.(k,fn)
  return {valid,editable:writableNow,token:()=>stamp,close(){
    live=false;stamp++;clearTimeout(timer)
    socket?.removeEventListener?.('close',disconnect)
    for(const [k,fn] of Object.entries(hooks))win?.removeEventListener?.(k,fn)
  }}
}

const { Plugin, Setting, showMessage, fetchSyncPost, toggleLeftDock, toggleRightDock } = require("siyuan");

function resolveDock(side, remembered, available) {
    if (remembered && available.includes(remembered)) return remembered;
    const fallback = side === "left" ? "file" : "backlink";
    return available.includes(fallback) ? fallback : undefined;
}

// The two panel choices and eight existing switches are independent files.
const historyName = side => "dock-history-v1-" + side + ".json";
const panelType = type => typeof type === "string" && type.length > 0 && type.length <= 256 && !/["\\\x00-\x1f]/.test(type);
function createFiles(plugin, changed, writeMs) {
    const notify = text => { if (plugin.active) showMessage(text, 4500, "error"); };
    const names = features.map(feature => feature.id + ".json");
    const panels = [historyName("left"), historyName("right")];
    const files = [...panels, ...names];
    const saved = new Map(), reads = new Map(), dirty = new Set();
    const refreshing = new Set(), observed = new Set();
    let stopped = false, timer, all = false;
    const session = createSession({
        appId: () => window.siyuan.ws?.app?.appId,
        canWrite: () => !!plugin.active && writable(window.siyuan),
        onRefresh: () => schedule(),
    });
    const writes = new Map(), revisions = new Map();
    const begin = file => {
        const marker = {};
        revisions.set(file, marker);
        return marker;
    };
    function valid(file, data) {
        return object(data) && Object.keys(data).length === 1 &&
            (panels.includes(file) ? panelType(data.type) : names.includes(file) && typeof data.enabled === "boolean");
    }
    const root = "/data/storage/petal/" + plugin.name;
    // In SiYuan 3.9 a missing getFile waits behind cloud account refresh.
    // Start at the plugin directory. Only walk up if it doesn't exist yet.
    async function listFiles(token, independent = false) {
        const until = Date.now() + 3000;
        let path = root, missingChild;
        for (;;) {
            if (!session.valid(token) || Date.now() >= until) throw Error("读取已过期");
            let res;
            if (independent) {
                const response = await fetch("/api/file/readDir", {
                    method: "POST", headers: {"Content-Type":"application/json"},
                    body: JSON.stringify({path}), redirect: "error",
                });
                if (!response.ok) throw Error("目录不可读");
                res = await response.json();
            } else {
                res = await fetchSyncPost("/api/file/readDir", {path}, undefined, false);
            }
            if (res?.code === 404 && path !== "/data/storage") {
                const cut = path.lastIndexOf("/");
                missingChild = path.slice(cut + 1);
                path = path.slice(0, cut);
                continue;
            }
            if (res?.code !== 0 || !Array.isArray(res.data) ||
                res.data.some(f => typeof f?.name !== "string" || !f.name || f.name.includes("/")))
                throw Error("目录不可读");
            const entries = new Map();
            for (const entry of res.data) {
                const key = entry.name.toLowerCase();
                // Reject ambiguous names for the affected file only.
                entries.set(key, entries.has(key) ? null : entry);
            }
            if (!missingChild) return entries;
            if (entries.has(missingChild.toLowerCase())) throw Error("目录状态不一致");
            return new Map();
        }
    }
    // Share only in-flight listings within one refresh. No write uses this cache.
    function batchListing(token, independent = false) {
        let pending;
        return () => pending ??= deadline(listFiles(token, independent)).finally(() => { pending = null; });
    }
    function listed(entries, file) {
        if (!entries.has(file)) {
            if (observed.has(file)) throw Error("已有配置缺失");
            return false;
        }
        // Even an unreadable file must not become a first-use default on recheck.
        observed.add(file);
        const entry = entries.get(file);
        if (entry?.name !== file || entry.isDir || entry.isSymlink) throw Error("配置文件异常");
        return true;
    }
    async function readFeature(file, token, until, listing) {
        const entries = await (listing ? listing() : deadline(listFiles(token)));
        if (!session.valid(token) || Date.now() >= until) throw Error("读取已过期");
        // loadData can return the old renderer cache after an IO error.
        if (plugin.data) delete plugin.data[file];
        if (!listed(entries, file)) return undefined;
        const value = await plugin.loadData(file);
        if (!session.valid(token)) throw Error("读取已过期");
        if (!valid(file, value)) throw Error("已有配置不可读");
        return {...value};
    }
    async function read(file, token, listing) {
        // A timed-out host callback can still fill plugin.data. Quarantine its file.
        if (reads.has(file)) throw Error("前次读取尚未结束");
        const marker = begin(file);
        const task = readFeature(file, token, Date.now() + 3000, listing).finally(() => {
            reads.delete(file);
            if (dirty.has(file) && !writes.has(file)) schedule(false);
        });
        reads.set(file, task);
        const data = await deadline(task);
        if (!session.valid(token)) throw Error("已停用");
        if (revisions.get(file) !== marker) throw Error("已有更新的读取");
        if (data) saved.set(file, data);
        return data;
    }
    function display(file, value) {
        if (!stopped && plugin.active && names.includes(file)) changed(file.slice(0, -5), value?.enabled);
    }
    async function refresh(targets = files) {
        const token = session.token();
        const listing = batchListing(token), recheck = batchListing(token, true);
        await Promise.all(targets.map(async file => {
            if (stopped || !session.valid(token)) return;
            // Coalesce focus/settings notifications through the entire read and
            // its fallback. A second probe would invalidate the first read.
            if (refreshing.has(file) || writes.has(file)) {
                dirty.add(file);
                if (writes.get(file)?.late)
                    await verifyFile(file, token).catch(() => {});
                return;
            }
            refreshing.add(file);
            let probe;
            try {
                // A timed-out host callback is still quarantined. Probe directly
                // until it settles, then let its cleanup schedule a fresh read.
                if (reads.has(file)) {
                    dirty.add(file);
                } else {
                    dirty.delete(file);
                    try {
                        await read(file, token, listing);
                        if (session.valid(token) && !writes.has(file)) display(file, saved.get(file));
                        return;
                    } catch {
                        if (!session.valid(token) || writes.has(file)) return;
                    }
                }
                probe = begin(file);
                await verifyFile(file, token, { marker: probe, refreshListing: recheck });
            } catch {
                // A later explicit save owns both the value and any warning.
                if (session.valid(token) && revisions.get(file) === probe && !writes.has(file))
                    notify(file + " 读取失败，已保留原设置。");
            } finally {
                refreshing.delete(file);
                if (dirty.has(file) && !writes.has(file) && !reads.has(file)) schedule(false);
            }
        }));
    }
    function schedule(full = true) {
        if (stopped) return;
        if (full) all = true;
        if (!timer) timer = setTimeout(() => {
            const targets = all ? files : [...dirty];
            timer = null; all = false;
            void refresh(targets);
        }, 60);
    }
    // Only this side's newest explicit selection may be staged for an
    // immediate reopen. A saved value and a proposed one are never confused.
    const proposed = new Map();
    async function verifyFile(file, token, { marker = begin(file), refreshListing } = {}) {
        const until = Date.now() + 3000;
        const active = () => session.valid(token) && !stopped && revisions.get(file) === marker && Date.now() <= until;
        const entries = await (refreshListing ? refreshListing() : deadline(listFiles(token, true)));
        if (!active()) throw Error("核对已过期");
        if (!listed(entries, file)) {
            // No default for an unconfirmed write or a previously saved setting.
            if (!refreshListing) throw Error("无法核实配置");
            display(file, undefined);
            return;
        }
        const value = await deadline(inspectFile(root + "/" + file, undefined, active), until - Date.now());
        if (!active() || !valid(file, value)) throw Error("无法核实配置");
        saved.set(file, value);
        display(file, value);
        return value;
    }
    async function set(file, data) {
        if (!valid(file, data) || stopped || !session.editable()) {
            if (!stopped) notify("连接或权限已变化，本次未保存。");
            return false;
        }
        const prior = writes.get(file);
        if (prior?.late) {
            notify("上次保存仍未确认，请核对后再操作。");
            return false;
        }
        const token = session.token();
        const active = () => session.valid(token) && !stopped;
        const base = prior?.data ?? saved.get(file);
        const job = { data, token };
        if (panels.includes(file)) proposed.set(file, job);
        writes.set(file, job);
        const release = () => {
            if (writes.get(file) === job) writes.delete(file);
            if (proposed.get(file) === job) proposed.delete(file);
            if (dirty.has(file) && !writes.has(file)) schedule(false);
        };
        job.done = (async () => {
            if (prior && !await prior.done) return false;
            if (!active() || job.late || prior?.late) return false;
            if (reads.has(file)) await deadline(reads.get(file));
            if (!active() || job.late) return false;
            const before = await read(file, token);
            if (!active() || job.late || !session.editable(token)) return false;
            if (equal(before, data)) { display(file, before); return true; }
            if (!equal(base, before)) {
                display(file, before);
                return false;
            }
            begin(file); // retire any earlier independent probe
            job.sent = true;
            try { await plugin.saveData(file, data); } catch { /* even an error can follow a disk write */ }
            if (!active()) return false;
            try { await read(file, token); }
            catch {
                if (!active()) return false;
                await verifyFile(file, token);
            }
            if (!active()) return false;
            display(file, saved.get(file));
            return equal(saved.get(file), data);
        })().catch(() => false).finally(release);
        let ok = false;
        try { ok = await deadline(job.done, writeMs ?? 5000); }
        catch {
            job.late = true;
            if (proposed.get(file) === job) proposed.delete(file);
            if (active()) {
                notify("面板或开关保存尚未确认，正在核对。");
                const applied = await verifyFile(file, token).catch(() => undefined);
                if (active() && writes.get(file) === job) notify(equal(applied, data) ? "已核实当前设置。" : "请核对设置，未自动重试。");
            }
            return false;
        }
        if (!ok && active()) notify(file + " 未确认保存，请检查当前设置。");
        return ok;
    }
    return {
        session: session.token,
        get(side) {
            const file = historyName(side), pending = proposed.get(file);
            return pending && session.valid(pending.token) ? pending.data.type : saved.get(file)?.type;
        },
        remember(side, type) {
            if (!["left", "right"].includes(side) || !panelType(type)) return;
            return set(historyName(side), {type});
        },
        set, refresh, schedule,
        close() {
            stopped = true;
            clearTimeout(timer);
            proposed.clear();
            session.close();
            return deadline(Promise.allSettled([...writes.values()].map(job => job.done)), 3500).catch(() => {});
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

    // Only an explicit selection may arm the observer. Rebuilds and focus changes are passive.
    let intended, expiry, intentSession;
    function cancel() {
        clearTimeout(expiry);
        intended = null;
    }
    function intend(event) {
        if (!event.isTrusted || (event.type === "keydown" ? !["Enter"," "].includes(event.key) : event.button !== 0)) return;
        cancel();
        const item = event.target?.closest?.(".dock__item[data-type]");
        if (!item || !buttons().includes(item) || item.getAttribute("aria-disabled") === "true") return;
        intended = item;
        intentSession = memory.session?.();
        expiry = setTimeout(cancel, 1000);
    }
    function rememberActive(records = []) {
        const item = intended;
        if (!item || intentSession !== memory.session?.() || !item.isConnected || !active(item) || getDock()?.panelVisible === false) return;
        if (!records.some(r => r.type === "attributes" && r.target === item &&
             !(r.oldValue || "").split(/\s+/).includes("dock__item--active"))) return;
        cancel();
        if (buttons().includes(item)) void memory.remember(side, item.dataset.type);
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
    }
    bind();
    const ready = () => { cancel(); bind(); };
    window.addEventListener("twosak-layout-ready", ready);

    function switchPanel() {
        cancel();
        bind();
        const dock = getDock();
        if (typeof dock?.hasActive !== "function" || typeof dock.toggleModel !== "function" || dock.hasActive()) {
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

    const selectKey = event => { intend(event); onKeyDown(event); };
    window.addEventListener("keydown", selectKey, true);
    window.addEventListener("pointerdown", intend, true);
    return () => {
        observer.disconnect();
        window.removeEventListener("twosak-layout-ready", ready);
        cancel();
        window.removeEventListener("keydown", selectKey, true);
        window.removeEventListener("pointerdown", intend, true);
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
            tip: "左侧单独记忆，没有记录时打开文档树。即使点掉最后一个面板，重启后也能找回。编辑正文时，若要输入 <kbd>{</kbd>，请暂时关闭这一项。",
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
            tip: "右侧单独记忆，没有记录时打开反向链接。即使点掉最后一个面板，重启后也能找回。编辑正文时，若要输入 <kbd>}</kbd>，请暂时关闭这一项。",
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
            tip: "每次移动 24 像素。只处理当前已加载的内容，选中文字时跳过。偏移保存在本机的当前思源工作空间，关闭后隐藏，重新开启后恢复。可按 Shift + Tab 向左移。",
        },
        defaultEnabled: false,
        enable: startHeading,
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

function validHeading(key, v) {
    return key.startsWith("heading/") && ident(key.slice(8)) && Number.isInteger(v) && Math.abs(v) <= 32;
}
// The heading feature has its own lifetime. Nothing in the file settings
// queue, or in another plugin, can delay a heading read.
function createHeadingStore({win = globalThis.window, appId, canWrite, request, bus,
    notify = () => {}, onDisconnect = () => {}, writeMs = 5000,
    verify = active => inspectFile("/data/storage/local.json", undefined, active)}) {
    const prefix = "siyuan-twosak/heading-v1/";
    const field = key => prefix + key.slice(8);
    const values = new Map(), blocked = new Set(), pending = new Map(), listeners = new Set();
    const changed = new Set();
    let ready = false, timer, full = false, closed = false, serial = 0, knownFile = false;
    const session = createSession({win, appId, canWrite,
        onRefresh: () => schedule(),
        onDisconnect: () => { ready = false; onDisconnect(); },
    });
    const api = (name, body = {}) => request("/api/storage/" + name, body);
    const available = () => ready && session.editable();
    const valid = key => ready && session.valid() && !blocked.has(key);
    const applied = new Map();
    async function refresh(keys) {
        const token = session.token(), order = ++serial;
        const active = () => session.valid(token);
        if (!active()) throw Error("连接已变化");
        const raw = await deadline(keys ? api("getLocalStorageVals", {keys: keys.map(field)}) : api("getLocalStorage"));
        if (!active() || !object(raw)) throw Error("无法读取标题设置");
        const wanted = new Set(keys || [...values.keys(), ...blocked]);
        if (!keys) for (const name of Object.keys(raw)) {
            if (name.startsWith(prefix) && ident(name.slice(prefix.length))) wanted.add("heading/" + name.slice(prefix.length));
        }
        if (Object.values(raw).some(x => x != null)) knownFile = true;
        const missing = [...wanted].filter(k => raw[field(k)] == null && !values.has(k) && (keys || !own(raw, field(k))));
        const uncertain = new Set(), empty = !keys && !Object.keys(raw).length;
        if (missing.length || empty) {
            try {
                const until = Date.now() + 3000;
                const file = await deadline(verify(() => active() && Date.now() < until));
                if (!active() || (file === undefined ? knownFile : !object(file))) throw Error("无法确认偏移记录");
                if (file) knownFile = true;
                if (empty && file && Object.keys(file).some(k => k.startsWith(prefix))) throw Error("标题设置读取不完整");
                for (const k of missing) if (file && own(file, field(k))) uncertain.add(k);
            } catch (error) {
                if (empty || !active()) throw error;
                for (const k of missing) uncertain.add(k);
            }
        }
        const delta = new Set();
        for (const k of wanted) {
            if (applied.get(k) > order) continue;
            applied.set(k, order);
            const name = field(k), v = raw[name];
            if (uncertain.has(k) || (keys && !own(raw, name)) || (v == null ? values.has(k) || !keys && own(raw,name) : !validHeading(k, v))) {
                if (!blocked.has(k)) notify("部分标题偏移无法读取，已保留上次显示。");
                blocked.add(k);
                continue;
            }
            blocked.delete(k);
            if (v !== undefined && v !== null && values.get(k) !== v) {
                values.set(k, v);
                delta.add(k);
            }
        }
        if (!keys) ready = true;
        if (delta.size) for (const fn of listeners) fn(delta);
    }
    function schedule(keys) {
        if (closed) return;
        if (!keys || !ready) full = true;
        else keys.forEach(k => changed.add(k));
        if (timer) return;
        timer = setTimeout(() => {
            const targets = full ? undefined : [...changed];
            timer = null; full = false; changed.clear();
            refresh(targets).catch(() => { if (!closed) notify("标题偏移暂时无法更新。"); });
        }, 60);
    }
    function event(e) {
        const {cmd, data} = e?.detail || {};
        if (!["setLocalStorageVal","setLocalStorageVals","removeLocalStorageVal","removeLocalStorageVals"].includes(cmd)) return;
        const keys = [data?.key, ...(Array.isArray(data?.keys) ? data.keys : []), ...Object.keys(data?.keyVals || {})]
            .filter(k => typeof k === "string" && k.startsWith(prefix) && ident(k.slice(prefix.length)))
            .map(k => "heading/" + k.slice(prefix.length));
        if (keys.length) schedule(keys);
    }
    bus?.on("ws-main", event);
    async function commit(update, {guard = () => true, basis} = {}) {
        const [key] = Object.keys(update), target = update[key], token = session.token();
        const status = state => ({[key]: state});
        if (Object.keys(update).length !== 1 || !available() || !validHeading(key, target)) return status("readonly");
        if (pending.has(key)) return status("unconfirmed");
        const active = () => session.valid(token);
        let expired = false, sent = false;
        const work = (async () => {
            await refresh([key]);
            if (!active() || expired || !session.editable(token) || !guard()) return status("readonly");
            if (!valid(key)) return status("failed");
            if (values.get(key) === target) return status("confirmed");
            if (basis && basis[key] !== values.get(key)) return status("conflict");
            sent = true;
            try { await api("setLocalStorageVals", {app: appId(), keyVals: {[field(key)]: target}}); }
            catch { /* confirm from storage */ }
            if (!active()) return status("unconfirmed");
            await refresh([key]);
            return status(valid(key) && values.get(key) === target ? "confirmed" : "unconfirmed");
        })().catch(() => status(sent ? "unconfirmed" : "failed"));
        pending.set(key, work);
        work.then(() => pending.delete(key));
        try { return await deadline(work, writeMs); }
        catch {
            expired = true;
            if (active() && sent) {
                void refresh([key]).then(() => {
                    if (active() && valid(key) && values.get(key) === target) notify("已核实当前缩进，请等待上次回执。");
                }).catch(() => {});
                work.then(result => {
                    if (active()) notify(result[key] === "confirmed" ? "标题缩进已核实。" : "请核对最新缩进。");
                });
            }
            return status("unconfirmed");
        }
    }
    return {
        load: () => refresh(), refresh, read: key => values.get(key), keys: () => values.keys(),
        available, valid, commit, session: session.token, busy: key => pending.has(key),
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        close() {
            closed = true; clearTimeout(timer); listeners.clear(); bus?.off("ws-main", event); session.close();
            return deadline(Promise.allSettled([...pending.values()]), 3500).catch(() => {});
        },
    };
}

function headingEdits(store, render, notice, liveBlock = () => true) {
    const values = new Map(), running = new Map();
    let stopped = false;
    const keyFor = id => "heading/" + id;
    function show(id, value) {
        if (value) values.set(id, value);
        else values.delete(id);
    }
    function clear() {
        for (const id of running.keys()) show(id, store.read(keyFor(id)));
        if (!stopped && running.size) render();
    }
    for (const k of store.keys()) show(k.slice(8), store.read(k));
    const unsubscribe = store.subscribe(keys => {
        for (const k of keys) {
            const id = k.slice(8);
            if (running.get(id)?.session !== store.session()) show(id, store.read(k));
        }
        if (!stopped) render();
    });
    async function drain(id, job) {
        const key = keyFor(id);
        const current = () => !stopped && job.session === store.session();
        try {
            while (current()) {
                const target = job.target;
                const result = await store.commit({[key]: target}, {
                    basis: {[key]: job.base}, guard: () => current() && liveBlock(id),
                });
                if (!current()) return;
                if (result[key] !== "confirmed" || store.read(key) !== target) {
                    notice("标题缩进未确认，已恢复最近读到的值。请核对后再操作。");
                    return;
                }
                if (job.target === target) return;
                job.base = target;
            }
        } catch {
            if (current()) notice("标题缩进未保存。");
        } finally {
            if (running.get(id) === job) running.delete(id);
            if (!stopped) { show(id, store.read(key)); render(); }
        }
    }
    function change(id, value) {
        const key = keyFor(id), job = running.get(id);
        if (stopped || !validHeading(key, value)) return;
        if (!liveBlock(id) || !store.available() || !store.valid(key)) {
            notice("连接、标题或权限已变化，本次缩进未保存。");
            return;
        }
        if (job ? job.session !== store.session() : store.busy(key)) {
            notice("上次标题缩进仍未确认，请稍后再按。");
            return;
        }
        show(id, value);
        if (job) job.target = value;
        else {
            const next = {session: store.session(), target: value, base: store.read(key)};
            running.set(id, next);
            next.work = Promise.resolve().then(() => drain(id, next));
        }
        render();
    }
    return {values, change, clear, stop() {stopped = true; unsubscribe();},
        flush: () => Promise.allSettled([...running.values()].map(job => job.work))};
}
function startHeading(plugin) {
    let live = true;
    const notice = text => { if (live) showMessage(text, 4500, "error"); };
    const workspace = plugin.workspace = createHeadingStore({
        bus: plugin.eventBus,
        onDisconnect: () => stop.clear(),
        appId: () => window.siyuan.ws?.app?.appId,
        canWrite: () => live && !!plugin.active && writable(window.siyuan) && !window.siyuan.config.editor?.readOnly,
        notify: notice,
        request: async (url, body) => {
            const res = await fetchSyncPost(url, body, undefined, false);
            if (res?.code !== 0) throw Error("思源未确认");
            return res.data;
        },
    });
    const stop = enableHeadingTab(plugin, notice);
    void workspace.load().catch(() => notice("标题偏移未能加载，请重新聚焦窗口核对。"));
    return () => {
        live = false;
        stop();
        plugin.workspace = null;
        return workspace.close();
    };
}

module.exports = class SiYuanToolbox extends Plugin {
    async onload() {
        this.active = new Map();
        this.setting = new Setting({ width: "min(760px, 94vw)", height: "min(90vh, 968px)" });
        const controls = this.controls = new Map();
        this.dockMemory = createFiles(this, (id, enabled) => {
            const control = controls.get(id);
            if (!this.active || !control) return;
            const { feature, input } = control;
            const next = enabled ?? feature.defaultEnabled;
            this.setEnabled(feature, next);
            input.checked = next;
            if (!control.saving) input.disabled = false;
        });
        for (const feature of features) {
            const input = document.createElement("input");
            input.id = "twosak-" + feature.id;
            input.type = "checkbox";
            input.className = "b3-switch";
            input.setAttribute("aria-label", feature.title);
            input.disabled = true;
            controls.set(feature.id, { feature, input });
            this.setupFeature(feature, input);
        }
        // 复用已绑定读写逻辑的开关，重开窗口时仅重建分组和图例。
        this.setting.addItem({
            title: "",
            direction: "row",
            createActionElement: () => {
                this.dockMemory.schedule();
                return buildSettings(controls);
            },
        });
        await this.dockMemory.refresh();
    }

    onLayoutReady() {
        window.dispatchEvent(new Event("twosak-layout-ready"));
    }

    // SiYuan otherwise reloads the entire plugin on a peer's save. A reload
    // would publish this window's open panels back to the other window.
    onDataChanged() {
        if (this.active) this.dockMemory.schedule();
    }

    setupFeature(feature, input) {
        const control = this.controls.get(feature.id);
        input.addEventListener("change", async () => {
            if (!this.active || control.saving) return;
            control.saving = true;
            input.disabled = true;
            const value = input.checked;
            // Stop pending heading input immediately. A failed disable restores the saved state.
            const pause = !value && feature.id === "heading-tab" && this.active.has(feature.id);
            if (pause) this.setEnabled(feature, false);
            try {
                const ok = await this.dockMemory.set(feature.id + ".json", {enabled: value});
                if (!ok && this.active && pause) this.dockMemory.schedule();
            } finally {
                control.saving = false;
                if (this.active) {
                    input.checked = this.active.has(feature.id);
                    input.disabled = false;
                }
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
        const active = this.active;
        this.active = null;
        this.setting?.close();
        const tasks = [this.dockMemory?.close()];
        for (const disable of active?.values() || []) tasks.push(disable());
        return deadline(Promise.allSettled(tasks), 3500).catch(() => {});
    }
};

function enableHeadingTab(plugin, notice) {
    const editor = ".protyle-content > .protyle-wysiwyg";
    const skip =
        ".sy__backlink,.block__popover,.protyle-wysiwyg__embed,.av,.search__preview,.b3-dialog,.protyle-preview,.protyle-wysiwyg--readonly";
    const heading = '[data-type="NodeHeading"][data-node-id]';
    const valid = (id) => /^\d{14}-[a-z0-9]{7}$/.test(id || "");
    const step = 24;
    const edits = headingEdits(plugin.workspace, render, notice, id => {
        if (!plugin.active || !plugin.workspace?.available() || !valid(id)) return false;
        return Array.from(document.querySelectorAll(heading + '[data-node-id="' + id + '"]')).some(inScope);
    });
    const changes=edits.values;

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
        if (!plugin.workspace?.available() || !plugin.workspace.valid("heading/" + id)) {
            e.preventDefault();
            e.stopImmediatePropagation();
            notice("当前无法核实标题偏移，请检查连接或权限。");
            return;
        }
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
        edits.change(id,value);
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
            "data-type",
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
    const stop = () => {
        edits.stop();
        watcher.disconnect();
        window.removeEventListener("keydown", keydown, true);
        window.removeEventListener("resize", schedule);
        cancelAnimationFrame(frame);
        style.remove();
    };
    stop.clear = edits.clear;
    return stop;
}
