import React from 'react';
import {Sparkles, Utensils, CarFront, ShoppingBag, House, HeartPulse, BookOpen,
  Clapperboard, Gift, Wallet, Banknote, CircleEllipsis, Tag, X} from 'lucide-react';

// IDs are stable across labels, translations, custom categories and reorderings.
const icons = new Map([
  ['', [Sparkles, '#5372aa']], ['food', [Utensils, '#ad6532']],
  ['transport', [CarFront, '#3074b2']], ['shopping', [ShoppingBag, '#9458bf']],
  ['housing', [House, '#266e67']], ['health', [HeartPulse, '#bf5261']],
  ['learning', [BookOpen, '#446abd']], ['entertainment', [Clapperboard, '#ac4f82']],
  ['social', [Gift, '#b57120']], ['salary', [Wallet, '#297654']],
  ['other-income', [Banknote, '#117d8a']], ['uncategorized', [CircleEllipsis, '#6a7380']],
]);

export function CategoryName({option}) {
  const [Icon, color] = icons.get(option.value) ?? [Tag, '#536f94'];
  const label = !option.value && option.label === '按用途自动分类' ? '自动分类' : option.label;
  return <span className="sd-category-name">
    <span aria-hidden="true" className="sd-category-icon" style={{'--category-color':color}}>
      <Icon size={17} strokeWidth={1.8}/>
    </span>
    <span>{label}</span>
  </span>;
}

export function CategoryHeader({onClose}) {
  return <div className="sd-category-header">
    <strong>选择分类</strong>
    <button type="button" aria-label="收起分类" onClick={onClose}><X size={18} aria-hidden="true"/></button>
  </div>;
}

// Keep selection, typeahead, Home/End, Escape and focus return owned by Radix.
// Only arrow movement in a grid differs from a single-column Select.
export function moveInCategoryGrid(event) {
  if (event.ctrlKey || event.altKey || event.metaKey || !event.key.startsWith('Arrow')) return;
  const grid = event.currentTarget.querySelector('.sd-select-viewport');
  const columns = Number(getComputedStyle(grid).getPropertyValue('--category-columns'));
  if (columns < 2) return;
  const items = [...grid.querySelectorAll('[role="option"]')];
  const index = items.indexOf(event.target);
  if (index < 0) return;
  const step = {ArrowDown:columns, ArrowUp:-columns, ArrowRight:1, ArrowLeft:-1}[event.key];
  if (!step) return;
  event.preventDefault();
  for (let i = index + step; i >= 0 && i < items.length; i += step) {
    if (items[i].hasAttribute('data-disabled')) continue;
    items[i].focus();
    break;
  }
}
