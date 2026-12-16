'use client';

import { Icon as Glyph } from '@astryxdesign/core/Icon';

import { memo, useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Cpu, Info, ShieldCheck, Wrench } from 'lucide-react';
import { Badge } from '@astryxdesign/core/Badge';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Drawer, DrawerHeader } from '@astryxdesign/core/Drawer';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import type { AssistantStatus, SessionEvent, ToolEvent } from '@/types/types';
import AudioMeter from './AudioMeter';
import StatusBadge from './StatusBadge';
import ToolEventList from './ToolEventList';

function useIsMobile(breakpointPx = 767): boolean {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${breakpointPx}px)`);
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [breakpointPx]);

  return isMobile;
}

export interface ActivityRailProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  status: AssistantStatus;
  toolEvents: ToolEvent[];
  sessionEvents: SessionEvent[];
  onDismissToolEvent: (id: string) => void;
  activeProvider?: string;
  activeModel?: string;
  isDegraded?: boolean;
  degradedReason?: string | null;
}

function ActivityRail({
  isOpen,
  onOpenChange,
  status,
  toolEvents,
  sessionEvents,
  onDismissToolEvent,
  activeProvider,
  activeModel,
  isDegraded,
  degradedReason,
}: ActivityRailProps) {
  const isMobile = useIsMobile();
  const useContentVisibility = sessionEvents.length > 50;

  const bodyContent = (
    <VStack gap={4}>
      <Card padding={3}>
        <VStack gap={2}>
          <HStack justify="between" align="center">
            <HStack gap={2} align="center">
              <Glyph icon={Cpu} size="sm" />
              <Text type="label">Runtime status</Text>
            </HStack>
            <StatusBadge status={status} isDegraded={isDegraded} />
          </HStack>
          <Text type="supporting" color="secondary">
            {isDegraded
              ? degradedReason || 'Demo fallback active (no external API key configured).'
              : activeProvider && activeModel
                ? `${activeProvider} · ${activeModel}`
                : 'Ready to process voice, text, or image prompts.'}
          </Text>
        </VStack>
      </Card>

      <AudioMeter status={status} />

      <VStack gap={2}>
        <HStack justify="between" align="center">
          <HStack gap={2} align="center">
            <Glyph icon={Wrench} size="sm" />
            <Heading level={3}>Tool outputs</Heading>
          </HStack>
          {toolEvents.length > 0 ? (
            <Badge variant="info" label={toolEvents.length} />
          ) : null}
        </HStack>

        {toolEvents.length > 0 ? (
          <ToolEventList
            events={toolEvents}
            onDismiss={onDismissToolEvent}
            defaultExpanded
          />
        ) : (
          <EmptyState
            isCompact
            title="No active tool outputs"
            description="Calendar invites (.ics), simulated smart-home updates, calculations, and lookups appear here and inline."
          />
        )}
      </VStack>

      <Divider />

      <VStack gap={2}>
        <HStack justify="between" align="center">
          <HStack gap={2} align="center">
            <Glyph icon={Activity} size="sm" />
            <Heading level={3}>Session log</Heading>
          </HStack>
          <Badge variant="neutral" label={sessionEvents.length} />
        </HStack>

        {sessionEvents.length > 0 ? (
          <List density="compact">
            {sessionEvents.map((ev) => {
              const StatusIcon =
                ev.status === 'warn'
                  ? AlertTriangle
                  : ev.status === 'success'
                    ? CheckCircle2
                    : Info;
              return (
                <ListItem
                  key={ev.id}
                  align="first-line"
                  startContent={<Glyph icon={StatusIcon} size="sm" />}
                  label={ev.title}
                  description={ev.subtitle}
                  className={useContentVisibility ? 'vox-cv-auto' : undefined}
                  endContent={
                    ev.timestamp > 0 ? (
                      <Timestamp
                        value={new Date(ev.timestamp).toISOString()}
                        format="time"
                      />
                    ) : undefined
                  }
                />
              );
            })}
          </List>
        ) : (
          <Text type="supporting" color="secondary">
            Voice, model, and tool transitions will log here as you interact.
          </Text>
        )}
      </VStack>

      <Card variant="muted" padding={3}>
        <HStack gap={2} align="start">
          <Glyph icon={ShieldCheck} size="sm" />
          <VStack gap={1}>
            <Text type="label">Audio privacy</Text>
            <Text type="supporting" color="secondary">
              The meter runs locally. Your browser may send audio to a recognition service. Voxelle receives transcripts and attachments.
            </Text>
          </VStack>
        </HStack>
      </Card>
    </VStack>
  );

  if (isMobile) {
    return (
      <BottomSheet
        isOpen={isOpen}
        onOpenChange={onOpenChange}
        label="Telemetry and tool activity"
        height="tall"
        purpose="info"
      >
        <VStack gap={3}>
          <DrawerHeader
            title="Activity & telemetry"
            subtitle="Live audio, tools, and session events"
            onOpenChange={onOpenChange}
            hasDivider
          />
          {bodyContent}
        </VStack>
      </BottomSheet>
    );
  }

  return (
    <Drawer
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      label="Telemetry and tool activity"
      side="end"
      width={380}
      purpose="info"
      padding={0}
    >
      <Layout
        height="fill"
        header={
          <DrawerHeader
            title="Activity & telemetry"
            subtitle="Live audio, tools, and session events"
            onOpenChange={onOpenChange}
            hasDivider
          />
        }
        content={<LayoutContent padding={4}>{bodyContent}</LayoutContent>}
      />
    </Drawer>
  );
}

export default memo(ActivityRail);
