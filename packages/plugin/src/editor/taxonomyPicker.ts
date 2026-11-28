import { Setting } from 'obsidian';

const NEW_OPTION_VALUE = '__hugo_create_new__';

export interface TaxonomyPickerOptions {
  label: string;
  description?: string;
  placeholder: string;
  existingOptions: string[];
  selected: string[];
  onChange: (nextSelected: string[]) => void;
}

/**
 * Renders a multi-select taxonomy picker (for tags or categories) featuring:
 * - Selected removable pill chips
 * - Dropdown of existing vault tags/categories
 * - Final dropdown option "+ 新建并输入名称..." revealing an inline input to create new values
 */
export function renderTaxonomyPicker(
  container: HTMLElement,
  options: TaxonomyPickerOptions
): void {
  const selected: string[] = Array.from(new Set(options.selected.map((s) => s.trim()).filter(Boolean)));
  const knownPool: string[] = Array.from(
    new Set([...options.existingOptions, ...selected].map((s) => s.trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const wrapper = container.createDiv({ cls: 'hugo-tax-picker' });
  const setting = new Setting(wrapper).setName(options.label);
  if (options.description) setting.setDesc(options.description);

  const controlsEl = wrapper.createDiv({ cls: 'hugo-tax-controls' });
  const chipsEl = controlsEl.createDiv({ cls: 'hugo-tax-chips' });
  const selectRow = controlsEl.createDiv({ cls: 'hugo-tax-select-row' });
  const selectEl = selectRow.createEl('select', { cls: 'hugo-tax-select' });
  const newRow = controlsEl.createDiv({ cls: 'hugo-tax-new-row hugo-hidden' });
  const newInput = newRow.createEl('input', {
    type: 'text',
    placeholder: options.placeholder,
    cls: 'hugo-tax-new-input'
  });
  const addBtn = newRow.createEl('button', { text: '添加', cls: 'mod-cta' });
  const cancelBtn = newRow.createEl('button', { text: '取消' });

  const emit = () => {
    options.onChange([...selected]);
  };

  const rebuildSelect = () => {
    selectEl.empty();
    selectEl.createEl('option', { value: '', text: `-- 选择已有${options.label} --` });
    for (const item of knownPool) {
      if (selected.includes(item)) continue;
      selectEl.createEl('option', { value: item, text: item });
    }
    selectEl.createEl('option', {
      value: NEW_OPTION_VALUE,
      text: '+ 新建并输入名称...'
    });
    selectEl.value = '';
  };

  const rebuildChips = () => {
    chipsEl.empty();
    if (selected.length === 0) {
      chipsEl.createSpan({ text: '未选择', cls: 'hugo-muted' });
      return;
    }
    for (const item of selected) {
      const chip = chipsEl.createSpan({ cls: 'hugo-tax-chip' });
      chip.createSpan({ text: item });
      const rm = chip.createEl('button', {
        text: '×',
        cls: 'hugo-tax-chip-rm',
        attr: { 'aria-label': `移除 ${item}` }
      });
      rm.addEventListener('click', (e) => {
        e.preventDefault();
        const idx = selected.indexOf(item);
        if (idx !== -1) selected.splice(idx, 1);
        rebuildChips();
        rebuildSelect();
        emit();
      });
    }
  };

  const commitNewInput = () => {
    const raw = newInput.value.trim();
    if (!raw) return;
    const entries = raw
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const entry of entries) {
      if (!knownPool.includes(entry)) knownPool.push(entry);
      if (!selected.includes(entry)) selected.push(entry);
    }
    knownPool.sort((a, b) => a.localeCompare(b));
    newInput.value = '';
    newRow.addClass('hugo-hidden');
    rebuildChips();
    rebuildSelect();
    emit();
  };

  selectEl.addEventListener('change', () => {
    const val = selectEl.value;
    if (!val) return;
    if (val === NEW_OPTION_VALUE) {
      newRow.removeClass('hugo-hidden');
      selectEl.value = '';
      setTimeout(() => newInput.focus(), 10);
      return;
    }
    if (!selected.includes(val)) {
      selected.push(val);
      rebuildChips();
      rebuildSelect();
      emit();
    }
  });

  addBtn.addEventListener('click', (e) => {
    e.preventDefault();
    commitNewInput();
  });

  cancelBtn.addEventListener('click', (e) => {
    e.preventDefault();
    newInput.value = '';
    newRow.addClass('hugo-hidden');
    selectEl.value = '';
  });

  newInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitNewInput();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      newInput.value = '';
      newRow.addClass('hugo-hidden');
    }
  });

  rebuildChips();
  rebuildSelect();
}
