const { createApp, ref, computed, onMounted, onBeforeUnmount, nextTick, watch } = Vue;

// Storage: everything stays on this device.
const KEY = 'cardfile.v1';
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const isoDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ukDate = iso => iso.split('-').reverse().join('/');
const toList = v => Array.isArray(v) ? v.map(String) : String(v || '').split(',').map(s => s.trim()).filter(Boolean);
function normalise(c) {
  return { id: String(c.id || newId()), title: String(c.title || 'Untitled card'), contentType: c.contentType === 'List' ? 'List' : 'Text',
    body: String(c.body || ''), group: toList(c.group), tags: toList(c.tags), icon: String(c.icon || ''), locked: c.locked === true, journal: c.journal === true,
    checklist: (Array.isArray(c.checklist) ? c.checklist : []).map(i => ({ id: String(i.id || newId()), text: String(i.text || ''), checked: i.checked === true, due: /^\d{4}-\d{2}-\d{2}$/.test(i.due) ? i.due : '', added: String(i.added || ''), dueTime: /^\d{2}:\d{2}$/.test(i.dueTime) ? i.dueTime : '' })) };
}
function readAll() { const raw = localStorage.getItem(KEY); return raw ? JSON.parse(raw).map(normalise) : []; }
function writeAll(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); }
  catch (e) { throw new Error('Could not save: phone storage is full or blocked.'); }
}
const repo = { cards: {
  list: async () => readAll().sort((a, b) => a.title.localeCompare(b.title)),
  create: async values => { const card = normalise(values); writeAll([...readAll(), card]); return card; },
  update: async (id, changes) => { const all = readAll(); const i = all.findIndex(c => c.id === id); if (i < 0) throw new Error('Card not found'); all[i] = normalise({ ...all[i], ...changes }); writeAll(all); return all[i]; },
  trash: async id => writeAll(readAll().filter(c => c.id !== id)),
} };

function htmlToText(value) {
  const marked = String(value).replace(/<br\s*\/?>|<\/(p|div|li|h[1-6])>/gi, '\n');
  return new DOMParser().parseFromString(marked, 'text/html').body.textContent.trim();
}
function parseCsv(text) {
  const rows = [[]]; let cell = '', quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch !== '"') cell += ch; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (ch === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else if (ch !== '\r') cell += ch;
  }
  rows.at(-1).push(cell);
  const [head, ...data] = rows.filter(r => r.some(Boolean));
  const names = (head || []).map(h => h.trim().toLowerCase());
  if (!names.includes('title')) throw new Error('That CSV has no Title column');
  return data.map(r => {
    const o = Object.fromEntries(names.map((n, i) => [n, r[i] || '']));
    return normalise({ title: o.title, body: htmlToText(o.body || ''), group: o.group, tags: o.tags, icon: o.icon, locked: /^(true|yes|1)$/i.test(o.locked || ''),
      contentType: o['content type'], checklist: String(o.checklist || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(text => ({ text })) });
  });
}

const UNFILED = '\u0000unfiled';
const COLOUR_KEY = 'cardfile.tabcolours';
const TABS_KEY = 'cardfile.tabs';
function readTabs() { try { const list = JSON.parse(localStorage.getItem(TABS_KEY)); return Array.isArray(list) ? list.map(String) : []; } catch (e) { return []; } }
const writeTabs = list => localStorage.setItem(TABS_KEY, JSON.stringify([...new Set(list)]));
const PASTELS = ['#ffd1dc', '#ffdfba', '#fff3b0', '#c9f2c7', '#c5e3ff', '#e2d1f9', '#b8efe6', '#f9cfc0', '#e6edb8', '#cdd6ff'];
// A group keeps its colour once it has one, even when other groups are added.
function tabColours(names) {
  let map = {};
  try { map = JSON.parse(localStorage.getItem(COLOUR_KEY)) || {}; } catch (e) { /* start again */ }
  const used = name => Object.values(map).filter(v => v === name).length;
  let added = false;
  for (const name of names) if (!Object.hasOwn(map, name)) { map[name] = [...PASTELS].sort((a, b) => used(a) - used(b))[0]; added = true; }
  if (added) try { localStorage.setItem(COLOUR_KEY, JSON.stringify(map)); } catch (e) { /* colours are not essential */ }
  return map;
}

const app = createApp({
  setup() {
    const cards = ref([]);
    const currentTime = ref('');
    const currentDate = ref('');
    let clockTimer = null;
    function updateClock() {
      const now = new Date();
      today.value = isoDate(now);
      currentTime.value = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
      currentDate.value = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(now);
    }
    const loading = ref(true);
    const search = ref('');
    const activeGroup = ref('');
    const selectedId = ref(null);
    const editorOpen = ref(false);
    const editingId = ref(null);
    const saving = ref(false);
    const checklistSaving = ref(false);
    const errorMessage = ref('');
    const deleteTarget = ref(null);
    const notice = ref('');
    const titleInput = ref(null);
    const checklistEl = ref(null);
    let checklistSortable = null;
    let checklistDragging = false;
    const draft = ref({ title: '', body: '', groups: [], newGroup: '', tagsText: '', icon: '', locked: false });
    let noticeTimer;

    const view = ref('tabs');
    const menuOpen = ref(false);
    const today = ref(isoDate(new Date()));
    const month = ref(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
    const pickedDay = ref('');
    const dated = computed(() => cards.value.filter(c => c.contentType === 'List').flatMap(card => card.checklist.filter(i => i.due).map(item => ({ card, item }))).sort((a, b) => a.item.checked - b.item.checked || (a.item.due + a.item.dueTime).localeCompare(b.item.due + b.item.dueTime)));
    const overdueCount = computed(() => dated.value.filter(t => !t.card.journal && !t.item.checked && t.item.due < today.value).length);
    // Within a day: timed events first, in time order.
    const tasksOn = iso => dated.value.filter(t => t.item.due === iso).sort((a, b) => (a.item.dueTime || '99').localeCompare(b.item.dueTime || '99'));
    const pickedTasks = computed(() => tasksOn(pickedDay.value));
    const isLate = t => !t.card.journal && !t.item.checked && t.item.due < today.value;
    const monthLabel = computed(() => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(month.value));
    const monthDays = computed(() => {
      const y = month.value.getFullYear(), m = month.value.getMonth();
      const lead = (month.value.getDay() + 6) % 7;
      const total = Math.ceil((lead + new Date(y, m + 1, 0).getDate()) / 7) * 7;
      return Array.from({ length: total }, (_, i) => { const d = new Date(y, m, 1 - lead + i); const iso = isoDate(d); return { iso, number: d.getDate(), inMonth: d.getMonth() === m, tasks: tasksOn(iso) }; });
    });
    // The calendar gets its own history entry, so the device back button returns to the cards.
    // "depth" counts the steps away from the tabs, so the Tabs button can jump straight there.
    const push = state => history.pushState({ ...state, depth: (history.state?.depth || 0) + 1 }, '');
    // Tabs are the front page. Each step deeper is a history entry, so the back button walks out again.
    function showCalendar() { push({ calendar: true }, ''); view.value = 'calendar'; }
    function openDay(iso) { push({ calendar: true, day: iso }, ''); pickedDay.value = iso; }
    function closeDay() { if (history.state?.day) history.back(); pickedDay.value = ''; }
    function leaveCalendar() { if (history.state?.calendar) history.go(history.state.day ? -2 : -1); }
    function openTab(name) {
      search.value = ''; activeGroup.value = name; selectedId.value = filteredCards.value[0]?.id ?? null;
      push({ cards: true, tab: name }, ''); view.value = 'cards';
    }
    function showTabs() { if (history.state?.depth) history.go(-history.state.depth); view.value = 'tabs'; }
    const onBack = event => {
      const state = event.state || {};
      view.value = state.calendar ? 'calendar' : state.cards ? 'cards' : 'tabs';
      pickedDay.value = state.day || '';
      if (state.cards) activeGroup.value = state.tab;
    };
    history.replaceState(null, '');
    window.addEventListener('popstate', onBack);
    function shiftMonth(step) { month.value = new Date(month.value.getFullYear(), month.value.getMonth() + step, 1); }
    let touch = null;
    function swipeStart(event) { touch = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null; }
    function swipeEnd(event) {
      if (!touch) return;
      const dx = event.changedTouches[0].clientX - touch.x, dy = event.changedTouches[0].clientY - touch.y;
      touch = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) shiftMonth(dx < 0 ? 1 : -1);
    }
    async function changeItem(cardId, itemId, change, message) {
      const card = cards.value.find(c => c.id === cardId);
      if (!card || card.locked) return;
      try { await repo.cards.update(cardId, { checklist: card.checklist.map(i => i.id === itemId ? { ...i, ...change } : i) }); if (message) notify(message); }
      catch (error) { notify(error.message); }
      await refresh(); await syncChecklistSortable();
    }
    const setChecked = (cardId, itemId, checked) => changeItem(cardId, itemId, { checked });
    // "added" records when the item first went on the calendar.
    const stamp = () => new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).replace(',', '');
    const toggleStamp = (cardId, itemId) => {
      const item = cards.value.find(c => c.id === cardId)?.checklist.find(i => i.id === itemId);
      if (!item || (item.added && !confirm(`Remove the time stamp ${item.added}?`))) return;
      return changeItem(cardId, itemId, { added: item.added ? '' : stamp() }, item.added ? 'Time stamp removed' : 'Time stamped');
    };
    const setDueTime = (cardId, itemId, dueTime) => changeItem(cardId, itemId, { dueTime }, dueTime ? 'Time set' : 'Time removed');
    const setDue = (cardId, itemId, due) => {
      return changeItem(cardId, itemId, due ? { due } : { due, dueTime: '' }, due ? 'Added to calendar' : 'Removed from calendar');
    };
    function openPicker(event) { if (!matchMedia('(pointer: fine)').matches) return; try { event.target.showPicker(); } catch (e) { /* the browser opens it itself */ } }
    function openTask(card) {
      search.value = ''; activeGroup.value = ''; selectedId.value = card.id; pickedDay.value = '';
      push({ cards: true, tab: '' }, ''); view.value = 'cards';
    }
    const tabs = computed(() => {
      const colours = tabColours(groups.value);
      const count = name => cards.value.filter(c => c.group.includes(name)).length;
      const loose = cards.value.filter(c => !c.group.length).length;
      return [{ key: '', name: 'All cards', count: cards.value.length, colour: '#e5e7eb' },
        ...groups.value.map(name => ({ key: name, name, count: count(name), colour: colours[name] })),
        ...(loose && groups.value.length ? [{ key: UNFILED, name: 'Unfiled', count: loose, colour: '#f3ead8' }] : [])];
    });
    const currentTab = computed(() => tabs.value.find(t => t.key === activeGroup.value) || { name: activeGroup.value === UNFILED ? 'Unfiled' : activeGroup.value, colour: '#e5e7eb' });
    function exportBackup() {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify({ cards: readAll(), tabs: readTabs(), colours: JSON.parse(localStorage.getItem(COLOUR_KEY) || '{}') }, null, 1)], { type: 'application/json' }));
      link.download = `cardfile-backup-${today.value}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }
    async function importFile(event) {
      const file = event.target.files[0]; event.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        let incoming;
        if (/\.csv$/i.test(file.name)) incoming = parseCsv(text);
        else {
          const data = JSON.parse(text);
          const list = Array.isArray(data) ? data : data?.cards;
          if (!Array.isArray(list)) throw new Error('That is not a Cardfile backup');
          incoming = list.map(normalise);
          if (Array.isArray(data.tabs)) writeTabs([...readTabs(), ...data.tabs.map(String)]);
          if (data.colours) localStorage.setItem(COLOUR_KEY, JSON.stringify({ ...data.colours, ...JSON.parse(localStorage.getItem(COLOUR_KEY) || '{}') }));
        }
        const all = new Map(readAll().map(c => [c.id, c]));
        incoming.forEach(c => all.set(c.id, c));
        writeAll([...all.values()]);
        await refresh(); menuOpen.value = false; notify(`${incoming.length} cards imported`);
      } catch (error) { menuOpen.value = false; notify(error.message || 'Could not import that file'); }
    }
    const savedTabs = ref(readTabs());
    const groups = computed(() => [...new Set([...savedTabs.value, ...cards.value.flatMap(card => Array.isArray(card.group) ? card.group : [])])].sort((a, b) => a.localeCompare(b)));
    function keepTabs() { const all = [...new Set([...readTabs(), ...cards.value.flatMap(card => card.group)])]; writeTabs(all); savedTabs.value = all; }
    // use the existing spelling if a typed name matches a tab apart from capitals
    const sameTab = name => groups.value.find(g => g.toLocaleLowerCase() === name.toLocaleLowerCase()) || name;
    // 14: new and delete
    const tabDialog = ref('');
    const newTabName = ref('');
    const tabError = ref('');
    function askNewTab() { newTabName.value = ''; tabError.value = ''; tabDialog.value = 'new'; }
    function createTab() {
      const name = newTabName.value.trim();
      if (!name) return;
      if (name.includes(',')) tabError.value = 'Please leave out commas.';
      else if (['all cards', 'unfiled'].includes(name.toLocaleLowerCase()) || sameTab(name) !== name || groups.value.includes(name)) tabError.value = 'There is already a tab with that name.';
      else { writeTabs([...readTabs(), name]); savedTabs.value = readTabs(); tabDialog.value = ''; notify('Tab added'); }
    }
    const oldTabName = ref('');
    function askRename(name) { oldTabName.value = name; newTabName.value = name; tabError.value = ''; tabDialog.value = 'rename'; }
    async function renameTab() {
      const from = oldTabName.value, to = newTabName.value.trim(), lower = to.toLocaleLowerCase();
      if (!to) return;
      if (to === from) { tabDialog.value = ''; return; }
      if (to.includes(',')) { tabError.value = 'Please leave out commas.'; return; }
      if (['all cards', 'unfiled'].includes(lower) || groups.value.some(g => g !== from && g.toLocaleLowerCase() === lower)) { tabError.value = 'There is already a tab with that name.'; return; }
      try {
        const swap = list => [...new Set(list.map(g => g === from ? to : g))];
        writeAll(readAll().map(c => ({ ...c, group: swap(c.group) })));
        writeTabs(swap(readTabs()));
        const colours = JSON.parse(localStorage.getItem(COLOUR_KEY) || '{}');
        if (colours[from]) { colours[to] = colours[from]; delete colours[from]; localStorage.setItem(COLOUR_KEY, JSON.stringify(colours)); }
        savedTabs.value = readTabs(); await refresh(); tabDialog.value = ''; notify('Tab renamed');
      } catch (error) { notify(error.message || 'Could not rename the tab'); }
    }
    async function deleteTab(name) {
      const count = cards.value.filter(c => c.group.includes(name)).length;
      if (!confirm(`Delete the "${name}" tab?\n\nNo cards are deleted. ${count} card(s) will be taken off this tab.`)) return;
      try {
        writeAll(readAll().map(c => ({ ...c, group: c.group.filter(g => g !== name) })));
        writeTabs(readTabs().filter(t => t !== name));
        const colours = JSON.parse(localStorage.getItem(COLOUR_KEY) || '{}'); delete colours[name]; localStorage.setItem(COLOUR_KEY, JSON.stringify(colours));
        savedTabs.value = readTabs(); await refresh(); tabDialog.value = ''; notify('Tab deleted');
      } catch (error) { notify(error.message || 'Could not delete the tab'); }
    }
    // 13: add several cards to the open tab
    const chosen = ref([]);
    const otherCards = computed(() => cards.value.filter(c => !c.group.includes(activeGroup.value)));
    const canAddCards = computed(() => activeGroup.value && activeGroup.value !== UNFILED);
    function askAddCards() { chosen.value = []; tabDialog.value = 'add'; }
    async function addToTab() {
      const name = activeGroup.value, ids = new Set(chosen.value);
      try { writeAll(readAll().map(c => ids.has(c.id) ? { ...c, group: [...new Set([...c.group, name])] } : c)); await refresh(); tabDialog.value = ''; notify(`${ids.size} card(s) added`); }
      catch (error) { notify(error.message || 'Could not add the cards'); }
    }
    const filteredCards = computed(() => {
      const query = search.value.trim().toLocaleLowerCase();
      const queryWords = query.match(/[\p{L}\p{N}]+/gu) || [];
      const rank = card => {
        const title = (card.title || '').toLocaleLowerCase();
        const content = [plainText(card.body), ...(card.checklist || []).map(item => item.text || '')].join(' ').toLocaleLowerCase();
        const titleWords = title.match(/[\p{L}\p{N}]+/gu) || [];
        const contentWords = content.match(/[\p{L}\p{N}]+/gu) || [];
        const prefixMatches = words => queryWords.length > 0 && queryWords.every(queryWord => words.some(word => word.startsWith(queryWord)));
        if (prefixMatches(titleWords)) return 0;
        if (prefixMatches(contentWords)) return 1;
        const otherText = [...(card.group || []), ...(card.tags || [])].join(' ').toLocaleLowerCase();
        const allText = [title, content, otherText].join(' ');
        return prefixMatches(allText.match(/[\p{L}\p{N}]+/gu) || []) ? 2 : -1;
      };
      return cards.value
        .filter(card => !activeGroup.value || (activeGroup.value === UNFILED ? !card.group.length : card.group.includes(activeGroup.value)))
        .map((card, index) => ({ card, index, rank: query ? rank(card) : 0 }))
        .filter(item => !query || item.rank >= 0)
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(item => item.card);
    });
    const selectedCard = computed(() => cards.value.find(card => card.id === selectedId.value) || null);

    async function refresh() {
      if (checklistDragging) return;
      const keepId = selectedId.value;
      try {
        cards.value = await repo.cards.list({ sort: [{ field: 'title', desc: false }] });
        if (keepId && cards.value.some(card => card.id === keepId)) selectedId.value = keepId;
        else if (selectedId.value && !cards.value.some(card => card.id === selectedId.value)) selectedId.value = null;
      } catch (error) {
        errorMessage.value = error.message || 'Could not load cards.';
      } finally { keepTabs(); loading.value = false; }
    }
    function onSearchInput(event) {
      search.value = event.target.value;
      if (search.value.trim()) {
        const firstMatch = filteredCards.value[0];
        selectedId.value = firstMatch ? firstMatch.id : null;
      }
    }
    function selectCard(card) { selectedId.value = card.id; }
    function splitValues(value) { return value.split(',').map(item => item.trim()).filter(Boolean).filter((item, index, all) => all.findIndex(v => v.toLocaleLowerCase() === item.toLocaleLowerCase()) === index); }
    function openEditor(card) {
      editingId.value = card ? card.id : null;
      draft.value = card ? { title: card.title || '', contentType: card.contentType || 'Text', body: card.body || '', checklistText: (card.checklist || []).map(item => item.text || '').join('\n\n'), groups: [...(card.group || [])], newGroup: '', tagsText: (card.tags || []).join(', '), icon: card.icon || '', locked: !!card.locked, journal: !!card.journal } : { title: '', contentType: 'Text', body: '', checklistText: '', groups: [], newGroup: '', tagsText: '', icon: '', locked: false, journal: false };
      errorMessage.value = '';
      editorOpen.value = true;
      nextTick(() => titleInput.value && titleInput.value.focus());
    }
    function newCard() {
      openEditor(null);
      if (view.value === 'cards' && activeGroup.value && activeGroup.value !== UNFILED) draft.value.groups = [activeGroup.value];
    }
    function editCard() { if (selectedCard.value && !selectedCard.value.locked) openEditor(selectedCard.value); }
    function closeEditor() { if (!saving.value) editorOpen.value = false; }
    async function saveCard() {
      const title = draft.value.title.trim();
      if (!title || saving.value) return;
      saving.value = true; errorMessage.value = '';
      const listItems = draft.value.checklistText.split('\n').map(text => text.trim()).filter(Boolean);
      const oldItems = [...(cards.value.find(c => c.id === editingId.value)?.checklist || [])];
      const checklist = listItems.map(text => { const at = oldItems.findIndex(item => item.text === text); return at < 0 ? { text } : oldItems.splice(at, 1)[0]; });
      const values = { title, contentType: draft.value.contentType, body: draft.value.contentType === 'Text' ? draft.value.body.trim() : '', checklist: draft.value.contentType === 'List' ? checklist : [], group: [...new Set([...draft.value.groups, ...splitValues(draft.value.newGroup).map(sameTab)])], tags: splitValues(draft.value.tagsText), icon: draft.value.icon.trim(), locked: !!draft.value.locked, journal: !!draft.value.journal };
      try {
        let saved;
        if (editingId.value) saved = await repo.cards.update(editingId.value, values);
        else saved = await repo.cards.create(values);
        await refresh();
        selectedId.value = saved.id;
        if (activeGroup.value && !(activeGroup.value === UNFILED ? !saved.group.length : saved.group.includes(activeGroup.value))) activeGroup.value = '';
        if (view.value !== 'cards') { push({ cards: true, tab: activeGroup.value }, ''); view.value = 'cards'; }
        editorOpen.value = false;
        notify(editingId.value ? 'Card updated' : 'Card created');
        await syncChecklistSortable();
      } catch (error) { errorMessage.value = error.message || 'Could not save this card.'; }
      finally { saving.value = false; }
    }
    async function deleteCard() {
      if (!deleteTarget.value) return;
      const id = deleteTarget.value.id;
      try { await repo.cards.trash(id); deleteTarget.value = null; if (selectedId.value === id) selectedId.value = null; await refresh(); notify('Card deleted'); }
      catch (error) { deleteTarget.value = null; notify(error.message || 'Could not delete card'); }
    }
    async function syncChecklistSortable() {
      await nextTick();
      checklistSortable?.destroy();
      checklistSortable = null;
      const card = selectedCard.value;
      if (!checklistEl.value || !card || card.contentType !== 'List' || card.locked || typeof Sortable === 'undefined') return;
      checklistSortable = Sortable.create(checklistEl.value, {
        handle: '.drag-handle',
        animation: 150,
        delay: 220,
        delayOnTouchOnly: true,
        touchStartThreshold: 5,
        onStart: () => { checklistDragging = true; },
        onEnd: async ({ item, from, oldIndex, newIndex }) => {
          item.remove();
          from.insertBefore(item, from.children[oldIndex] || null);
          checklistDragging = false;
          if (oldIndex === newIndex) return;
          const selected = selectedCard.value;
          if (!selected || selected.locked) return;
          const original = [...(selected.checklist || [])];
          const reordered = [...original];
          const [moved] = reordered.splice(oldIndex, 1);
          reordered.splice(newIndex, 0, moved);
          selected.checklist = reordered;
          checklistSaving.value = true;
          try {
            await repo.cards.update(selected.id, { checklist: reordered });
            notify('List order saved');
          } catch (error) {
            selected.checklist = original;
            notify(error.message || 'Could not save list order');
          } finally {
            checklistSaving.value = false;
            await refresh();
            await syncChecklistSortable();
          }
        },
      });
    }
    async function toggleChecklist(index, checked) {
      const card = selectedCard.value;
      if (!card || card.locked || checklistSaving.value) return;
      const updated = (card.checklist || []).map((item, i) => i === index ? { ...item, checked } : item);
      checklistSaving.value = true;
      try { await repo.cards.update(card.id, { checklist: updated }); await refresh(); }
      catch (error) { notify(error.message || 'Could not update list item'); await refresh(); }
      finally { checklistSaving.value = false; }
    }
    async function unlockCard() {
      if (!selectedCard.value) return;
      try { await repo.cards.update(selectedCard.value.id, { locked: false }); await refresh(); notify('Card unlocked'); }
      catch (error) { notify(error.message || 'Could not unlock this card'); }
    }
    function askDelete() { if (selectedCard.value && !selectedCard.value.locked) deleteTarget.value = selectedCard.value; }
    function notify(message) { notice.value = message; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => notice.value = '', 2500); }
    function plainText(value) { return (value || '').replace(/\n/g, ' ').replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li|h[1-6])>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/\s+/g, ' ').trim(); }
    function excerpt(value) { const text = plainText(value); return text.length > 86 ? text.slice(0, 83) + '…' : text; }
    watch(() => [selectedId.value, selectedCard.value?.contentType, selectedCard.value?.locked], syncChecklistSortable);
    onMounted(() => { refresh(); window.addEventListener('storage', refresh); updateClock(); clockTimer = setInterval(updateClock, 1000); });
    onBeforeUnmount(() => { window.removeEventListener('storage', refresh); if (clockTimer) clearInterval(clockTimer); checklistSortable?.destroy(); clearTimeout(noticeTimer); });
    return { askRename, renameTab, cards, loading, checklistEl, currentTime, currentDate, search, onSearchInput, activeGroup, selectedId, selectedCard, filteredCards, groups, editorOpen, editingId, saving, checklistSaving, errorMessage, deleteTarget, notice, draft, titleInput, newCard, selectCard, editCard, closeEditor, saveCard, askDelete, deleteCard, unlockCard, toggleChecklist, plainText, excerpt, view, menuOpen, today, pickedDay, pickedTasks, isLate, openDay, closeDay, swipeStart, swipeEnd, overdueCount, monthLabel, monthDays, shiftMonth, setChecked, setDue, openPicker, setDueTime, toggleStamp, openTask, exportBackup, importFile, ukDate, showCalendar, tabDialog, newTabName, tabError, askNewTab, createTab, deleteTab, chosen, otherCards, canAddCards, askAddCards, addToTab, leaveCalendar, openTab, showTabs, tabs, currentTab };
  },
});

app.mount('#app');
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js');
navigator.storage?.persist?.();
