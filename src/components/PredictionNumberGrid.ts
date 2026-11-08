import { createElement } from 'react';

export function PredictionNumberGrid({ options, selected, onSelect, disabled = false, counts = {} }: {
  options: number[];
  selected: number | undefined;
  onSelect: (number: number) => void;
  disabled?: boolean;
  counts?: Record<number, number>;
}) {
  return createElement('div', {
    className: 'earn-number-grid', role: 'group',
    'aria-label': options.length ? `Choose a prediction number from ${options[0]} to ${options[options.length - 1]}` : 'Prediction numbers unavailable',
  }, options.map((number) => createElement('button', {
    key: number, type: 'button',
    className: `earn-number ${selected === number ? 'selected' : ''}`,
    'aria-pressed': selected === number,
    disabled,
    onClick: () => onSelect(number),
  }, number, counts[number] ? createElement('small', { className: 'earn-number-count', 'aria-label': `${counts[number]} selected` }, `×${counts[number]}`) : null)));
}
