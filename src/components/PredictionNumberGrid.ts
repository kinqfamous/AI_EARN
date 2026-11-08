import { createElement } from 'react';

export function PredictionNumberGrid({ options, selected, onSelect }: {
  options: number[];
  selected: number | undefined;
  onSelect: (number: number) => void;
}) {
  return createElement('div', {
    className: 'earn-number-grid', role: 'group',
    'aria-label': options.length ? `Choose a prediction number from ${options[0]} to ${options[options.length - 1]}` : 'Prediction numbers unavailable',
  }, options.map((number) => createElement('button', {
    key: number, type: 'button',
    className: `earn-number ${selected === number ? 'selected' : ''}`,
    'aria-pressed': selected === number,
    onClick: () => onSelect(number),
  }, number)));
}
