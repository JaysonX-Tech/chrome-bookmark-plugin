const byId = id => document.getElementById(id);
const supported = url => /^(https?|file):\/\//i.test(url);

class PopupManager {
    items = [];
    folders = [];
    matches = [];
    selected = 0;

    text(zh, en) {
        return this.english ? en : zh;
    }

    async init() {
        this.english = (await chrome.storage.sync.get('language').catch(() => ({}))).language === 'en';
        if (this.english) {
            document.documentElement.lang = 'en';
            document.title = 'Bookmarks';
            document.querySelectorAll('[data-en]').forEach(el => el.textContent = el.dataset.en);
            byId('query').placeholder = 'Search bookmarks, URLs or folders';
            byId('query').setAttribute('aria-label', 'Search bookmarks');
            byId('clear').setAttribute('aria-label', 'Clear search');
        }
        byId('home').onclick = () => this.open(chrome.runtime.getURL('newtab.html'));
        byId('export').onclick = () => this.exportBookmarks();
        byId('collect').onclick = () => this.edit();
        byId('cancel').onclick = () => this.closeEditor();
        byId('editor').onsubmit = event => {
            event.preventDefault();
            this.save();
        };
        byId('folder').onchange = () => this.markRecent();
        byId('query').oninput = () => this.search();
        byId('clear').onclick = () => this.clear();
        document.addEventListener('keydown', event => this.keydown(event));
        byId('query').focus();
        [this.tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
        await this.refresh();
    }

    async refresh() {
        const roots = await chrome.bookmarks.getTree();
        this.items = [];
        this.folders = [];
        const walk = (nodes, path, locked) => {
            for (const node of nodes) {
                const readOnly = locked || !!node.unmodifiable;
                if (node.url) {
                    this.items.push({ ...node, path, readOnly, key: [node.title, node.url, path].join(' ').toLowerCase() });
                } else {
                    const name = node.title || this.text('未命名文件夹', 'Untitled folder');
                    const fullPath = path ? path + ' / ' + name : name;
                    this.folders.push({ id: node.id, name, path: fullPath, readOnly });
                    walk(node.children || [], fullPath, readOnly);
                }
            }
        };
        for (const root of roots) walk(root.children || [], '', false);
        const count = this.items.length;
        const folders = this.folders.length;
        byId('stats').textContent = this.text(`${count} 个书签 · ${folders} 个文件夹`, `${count} bookmarks · ${folders} folders`);
        const existing = this.items.filter(item => item.url === this.tab?.url);
        this.current = existing.find(item => !item.readOnly) || existing[0];
        byId('collect').hidden = !supported(this.tab?.url) || !this.folders.some(f => !f.readOnly);
        byId('collect').disabled = !!this.current?.readOnly;
        byId('collect').classList.toggle('saved', !!this.current);
        byId('collectText').textContent = this.current?.readOnly ? this.text('已收藏 · 只读', 'Saved · Read only')
            : this.current ? this.text('已收藏 · 编辑书签', 'Edit saved bookmark') : this.text('收藏当前页面', 'Bookmark this page');
        byId('collect').title = this.current?.path || this.tab?.title || '';
        this.search();
    }

    async open(url) {
        try {
            await chrome.tabs.create({ url });
            window.close();
        } catch {
            this.notify(this.text('无法打开此地址', 'Cannot open this address'));
        }
    }

    clear() {
        byId('query').value = '';
        this.search();
        byId('query').focus();
    }

    search() {
        const query = byId('query');
        const words = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const list = byId('results');
        list.replaceChildren();
        query.removeAttribute('aria-activedescendant');
        byId('actions').hidden = !!words.length;
        byId('clear').hidden = !query.value;
        byId('hint').hidden = !words.length;
        this.matches = words.length ? this.items.filter(item => supported(item.url) && words.every(word => item.key.includes(word))) : [];
        list.hidden = !this.matches.length;
        query.setAttribute('aria-expanded', String(!list.hidden));
        if (!words.length) return;
        byId('hint').textContent = list.hidden ? this.text('没有匹配的书签', 'No matching bookmarks')
            : this.text('↑ ↓ 选择　↵ 新标签页打开　Esc 清空', '↑ ↓ Select · Enter Open in new tab · Esc Clear');
        this.matches.forEach((item, index) => {
            const row = document.createElement('div');
            row.id = 'match-' + index;
            row.setAttribute('role', 'option');
            row.title = item.url;
            const title = document.createElement('span');
            title.textContent = item.title || item.url;
            const detail = document.createElement('small');
            detail.textContent = (URL.canParse(item.url) ? new URL(item.url).host || item.url : item.url) + ' · ' + item.path;
            row.append(title, detail);
            // 只响应指针移动，避免方向键滚动列表时静止的鼠标抢回选中项。
            row.onpointermove = event => {
                if (event.pointerType !== 'touch' && this.selected !== index) {
                    this.select(index, { scroll: false });
                }
            };
            row.onclick = () => this.open(item.url);
            list.append(row);
        });
        if (!list.hidden) this.select(0);
    }

    select(index, { scroll = true } = {}) {
        const rows = byId('results').children;
        rows[this.selected]?.setAttribute('aria-selected', 'false');
        this.selected = (index + rows.length) % rows.length;
        const row = rows[this.selected];
        row.setAttribute('aria-selected', 'true');
        byId('query').setAttribute('aria-activedescendant', row.id);
        if (!scroll) return;
        const list = byId('results');
        const top = row.offsetTop - list.offsetTop;
        if (top < list.scrollTop) list.scrollTop = top;
        else if (top + row.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTop = top + row.offsetHeight - list.clientHeight;
        }
    }

    keydown(event) {
        if (event.isComposing) return;
        if (event.key === 'Escape' && (!byId('editor').hidden || byId('query').value)) {
            event.preventDefault();
            if (byId('editor').hidden) this.clear();
            else if (!byId('save').disabled) this.closeEditor();
            return;
        }
        if (event.target !== byId('query') || !this.matches.length) return;
        if (event.key === 'Enter') this.open(this.matches[this.selected].url);
        if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
            event.preventDefault();
            this.select(this.selected + (event.key === 'ArrowDown' ? 1 : -1));
        }
    }

    edit() {
        byId('status').hidden = true;
        byId('heading').textContent = this.current ? this.text('编辑书签', 'Edit bookmark') : this.text('收藏当前页面', 'Bookmark this page');
        byId('title').value = this.current?.title || this.tab.title || this.tab.url;
        byId('url').value = this.tab.url;
        const folders = this.folders.filter(folder => !folder.readOnly);
        const select = byId('folder');
        select.replaceChildren(...folders.map(f => new Option(f.path, f.id)));
        // 优先列出本机最近保存的目录，首次使用时按书签添加时间补足。
        const latest = [...this.items].sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0));
        const ids = new Set([...this.recentIds(), ...latest.map(item => item.parentId)]);
        const available = new Map(folders.map(f => [f.id, f]));
        const recent = [...ids].filter(id => available.has(id)).slice(0, 3);
        select.value = this.current?.parentId || recent[0] || folders[0].id;
        const group = byId('recent');
        group.hidden = !recent.length;
        const label = document.createElement('span');
        label.textContent = this.text('最近', 'Recent');
        group.replaceChildren(label);
        for (const id of recent) {
            const folder = available.get(id);
            const button = document.createElement('button');
            button.type = 'button';
            button.title = folder.path;
            button.textContent = folder.name;
            button.value = id;
            button.onclick = () => {
                select.value = id;
                this.markRecent();
            };
            group.append(button);
        }
        this.markRecent();
        byId('panel').hidden = true;
        byId('editor').hidden = false;
        byId('title').focus();
        byId('title').setSelectionRange(0, 0);
    }

    recentIds() {
        try {
            const ids = JSON.parse(localStorage.getItem('popupRecentFolders') || '[]');
            return Array.isArray(ids) ? ids : [];
        } catch { return []; }
    }

    markRecent() {
        document.querySelectorAll('#recent button').forEach(button =>
            button.setAttribute('aria-pressed', String(button.value === byId('folder').value)));
    }

    closeEditor() {
        byId('editor').hidden = true;
        byId('panel').hidden = false;
        byId('status').hidden = true;
        byId('query').focus();
    }

    async save() {
        if (byId('save').disabled) return;
        const title = byId('title').value.trim();
        const url = byId('url').value.trim();
        const parentId = byId('folder').value;
        if (!title || !supported(url) || !URL.canParse(url)) {
            this.notify(this.text('请填写标题及有效的 HTTP、HTTPS 或文件地址', 'Enter a title and a valid HTTP, HTTPS or file URL'));
            return;
        }
        byId('save').disabled = byId('cancel').disabled = true;
        let moved = false;
        try {
            if (this.current) {
                if (this.current.parentId !== parentId) {
                    await chrome.bookmarks.move(this.current.id, { parentId });
                    this.current.parentId = parentId;
                    moved = true;
                }
                if (title !== this.current.title || url !== this.current.url) {
                    await chrome.bookmarks.update(this.current.id, { title, url });
                }
            } else {
                await chrome.bookmarks.create({ parentId, title, url });
            }
        } catch {
            this.notify(moved ? this.text('已移动，标题或网址未保存，请重试', 'Moved, but details were not saved. Try again.')
                : this.text('保存失败，请检查文件夹和网址', 'Could not save. Check folder and URL.'));
            return;
        } finally {
            byId('save').disabled = byId('cancel').disabled = false;
        }
        const ids = [parentId, ...this.recentIds().filter(id => id !== parentId)].slice(0, 3);
        try { localStorage.setItem('popupRecentFolders', JSON.stringify(ids)); }
        catch { /* 目录偏好不可用不影响书签保存 */ }
        byId('collect').disabled = true;
        this.closeEditor();
        try {
            await this.refresh();
            this.notify(this.text('书签已保存', 'Bookmark saved'));
        } catch {
            this.notify(this.text('已保存，请重新打开面板刷新', 'Saved. Reopen to refresh.'));
        }
    }

    notify(message) {
        const status = byId('status');
        clearTimeout(this.timer);
        status.textContent = message;
        status.hidden = false;
        this.timer = setTimeout(() => { status.hidden = true; }, 3500);
    }

    // 导出书签（Netscape Bookmark File Format —— Chrome/Firefox/Edge 都能原生导入）
    async exportBookmarks() {
        try {
            const bookmarkTree = await chrome.bookmarks.getTree();
            const html = this.bookmarksToNetscapeHtml(bookmarkTree);

            const blob = new Blob([html], { type: 'text/html' });
            const url = URL.createObjectURL(blob);

            const a = document.createElement('a');
            a.href = url;
            a.download = `bookmarks_${new Date().toISOString().split('T')[0]}.html`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);

            URL.revokeObjectURL(url);

            this.notify(this.text('已开始导出', 'Export started'));
        } catch (error) {
            console.error('导出书签失败:', error);
            this.notify(this.text('导出失败，请重试', 'Export failed. Try again.'));
        }
    }

    // 将 chrome.bookmarks 的 tree 序列化为 Netscape Bookmark File Format。
    // 这是 Chrome/Firefox/Edge/Safari 通用的书签导入格式（chrome://bookmarks → 导入）。
    bookmarksToNetscapeHtml(tree) {
        const escape = (s) => String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');

        // Chrome 的 dateAdded 是毫秒；Netscape 格式约定是秒
        const toSec = (ms) => ms ? Math.floor(ms / 1000) : '';
        const indent = (level) => '    '.repeat(level);

        const lines = [
            '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
            '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
            '<TITLE>Bookmarks</TITLE>',
            '<H1>Bookmarks</H1>',
            '<DL><p>'
        ];

        const walk = (nodes, level) => {
            nodes.forEach(node => {
                if (node.url) {
                    const add = toSec(node.dateAdded);
                    lines.push(
                        `${indent(level)}<DT><A HREF="${escape(node.url)}"`
                        + `${add ? ` ADD_DATE="${add}"` : ''}>`
                        + `${escape(node.title || node.url)}</A>`
                    );
                } else if (node.children) {
                    if (node.title) {
                        // 普通文件夹
                        const add = toSec(node.dateAdded);
                        const mod = toSec(node.dateGroupModified);
                        lines.push(
                            `${indent(level)}<DT><H3`
                            + `${add ? ` ADD_DATE="${add}"` : ''}`
                            + `${mod ? ` LAST_MODIFIED="${mod}"` : ''}>`
                            + `${escape(node.title)}</H3>`
                        );
                        lines.push(`${indent(level)}<DL><p>`);
                        walk(node.children, level + 1);
                        lines.push(`${indent(level)}</DL><p>`);
                    } else {
                        // 根节点没有标题，跳过包裹层直接递归子节点
                        walk(node.children, level);
                    }
                }
            });
        };

        walk(tree, 1);
        lines.push('</DL><p>');
        return lines.join('\n');
    }

}

const popup = new PopupManager();
popup.init().catch(() => popup.notify(popup.text('无法读取书签，请重新打开面板', 'Cannot load bookmarks. Reopen the panel.')));
