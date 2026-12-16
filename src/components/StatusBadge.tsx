'use client';

import { Icon as Glyph } from '@astryxdesign/core/Icon';

import { Circle, Loader2, Mic, Volume2 } from 'lucide-react';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/Stack';
import type { AssistantStatus } from '@/types/types';

interface StatusBadgeProps {
  status: AssistantStatus;
  isDegraded?: boolean;
}

const STATUS_META: Record<
  AssistantStatus,
  { label: string; variant: 'primary' | 'info' | 'warning' | 'blue'; Icon: typeof Circle }
> = {
  idle: { label: 'Ready', variant: 'primary', Icon: Circle },
  listening: { label: 'Listening', variant: 'info', Icon: Mic },
  processing: { label: 'Thinking', variant: 'warning', Icon: Loader2 },
  speaking: { label: 'Speaking', variant: 'blue', Icon: Volume2 },
};

/**
 * Header / telemetry status badge with non-color icon + text cues.
 */
export default function StatusBadge({ status, isDegraded }: StatusBadgeProps) {
  const meta = STATUS_META[status];
  const { Icon } = meta;

  return (
    <HStack gap={1} align="center">
      <Glyph
        icon={Icon}
        size="sm"
        color={isDegraded && status === 'idle' ? 'warning' : meta.variant}
      />
      <Text type="label">{isDegraded && status === 'idle' ? 'Demo mode' : meta.label}</Text>
    </HStack>
  );
}
