import { useState } from 'react';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { FavoriteToggle } from './favorite-toggle';

function Live({ initial, subject }: { initial: boolean; subject?: string }) {
  const [favorite, setFavorite] = useState(initial);
  return (
    <FavoriteToggle
      favorite={favorite}
      {...(subject === undefined ? {} : { subject })}
      onChange={(next) => {
        setFavorite(next);
        logAction('onChange')(next);
      }}
    />
  );
}

const meta = {
  title: 'Domain/FavoriteToggle',
  component: FavoriteToggle,
  args: { favorite: false, onChange: logAction('onChange'), subject: 'this list' },
  render: (args) => <Live initial={args.favorite} {...(args.subject === undefined ? {} : { subject: args.subject })} />,
} satisfies Meta<typeof FavoriteToggle>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Favorite: Story = { args: { favorite: true } };

export const Task: Story = { args: { favorite: false, subject: 'TASK-118' } };
