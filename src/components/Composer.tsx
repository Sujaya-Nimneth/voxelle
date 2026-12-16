'use client';

import { Icon as Glyph } from '@astryxdesign/core/Icon';

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, ImagePlus, Mic, MicOff, Square, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@astryxdesign/core/Button';
import {
  ChatComposer,
  ChatComposerDrawer,
  ChatComposerInput,
  ChatSendButton,
  type ChatComposerInputHandle,
} from '@astryxdesign/core/Chat';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Token } from '@astryxdesign/core/Token';
import { MAX_PROMPT } from '@/lib/limits';
import type { AssistantStatus } from '@/types/types';
import ImageDropzone, { validateAndReadImageFile } from './ImageDropzone';

function hasOpenDialogOverlay(): boolean {
  return Array.from(
    document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"]')
  ).some((element) => element.getClientRects().length > 0);
}

export interface ComposerProps {
  status: AssistantStatus;
  isListening: boolean;
  sttSupported: boolean;
  interimTranscript?: string;
  uploadedImage: string | null;
  onImageChange: (dataUrl: string | null) => void;
  onSendMessage: (text: string) => boolean | void;
  onStopGenerating: () => void;
  onToggleListening: () => void;
  onStopSpeaking: () => void;
  autoSpeak: boolean;
  onToggleAutoSpeak: () => void;
  focusRequestCount?: number;
}

export const Composer = memo(function Composer({
  status,
  isListening,
  sttSupported,
  interimTranscript,
  uploadedImage,
  onImageChange,
  onSendMessage,
  onStopGenerating,
  onToggleListening,
  onStopSpeaking,
  autoSpeak,
  onToggleAutoSpeak,
  focusRequestCount = 0,
}: ComposerProps) {
  const [draft, setDraft] = useState('');
  const [showDropzone, setShowDropzone] = useState(false);
  const [fileError, setFileError] = useState('');
  const [attachedFileName, setAttachedFileName] = useState<string>('Attached image');
  const inputHandleRef = useRef<ChatComposerInputHandle | null>(null);

  const isProcessing = status === 'processing';
  const [vision, setVision] = useState<boolean | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/chat', { signal: controller.signal })
      .then((response) => response.json())
      .then((data) => setVision(data.vision === true))
      .catch(() => {
        if (!controller.signal.aborted) setVision(false);
      });
    return () => controller.abort();
  }, []);
  const tooLong = draft.length > MAX_PROMPT;
  const canSend = !tooLong && !isProcessing && (draft.trim().length > 0 || Boolean(uploadedImage));

  // External focus trigger (e.g., PermissionWarning "Focus input" action)
  useEffect(() => {
    if (focusRequestCount > 0) {
      inputHandleRef.current?.focus();
    }
  }, [focusRequestCount]);

  // Global `/` shortcut to focus composer input when not typing in another field or dialog
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (hasOpenDialogOverlay()) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      inputHandleRef.current?.focus();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const selection = useRef(0);
  useEffect(
    () => () => {
      selection.current++;
    },
    []
  );
  const selectFile = useCallback(
    (file: File | null) => {
      const id = ++selection.current;
      onImageChange(null);
      setFileError('');
      if (!file) return;
      validateAndReadImageFile(
        file,
        (url, validFile) => {
          if (selection.current !== id) return;
          onImageChange(url);
          setAttachedFileName(validFile.name || 'Pasted image');
          setShowDropzone(false);
        },
        (error) => {
          if (selection.current === id) setFileError(error);
        }
      );
    },
    [onImageChange]
  );

  // Global image paste (⌘V / Ctrl+V) when no modal overlay is active
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (hasOpenDialogOverlay()) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const pasted = item.getAsFile();
          if (pasted) {
            e.preventDefault();
            selectFile(pasted);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [selectFile]);

  const submitMessage = useCallback(
    (rawValue?: string) => {
      if (isProcessing) return;
      const text = (rawValue ?? draft).trim();
      if (text.length > MAX_PROMPT || (!text && !uploadedImage)) return;
      const accepted = onSendMessage(text || 'Describe this image');
      if (accepted === false) return;
      setDraft('');
      setFileError('');
      setShowDropzone(false);
    },
    [draft, isProcessing, uploadedImage, onSendMessage]
  );

  const drawerOpen = showDropzone || Boolean(uploadedImage);

  const drawerContent = drawerOpen ? (
    <ChatComposerDrawer
      count={uploadedImage ? 1 : undefined}
      label={uploadedImage ? attachedFileName : 'Attach image'}
    >
      <VStack gap={2}>
        {vision !== true && (
          <Text type="supporting" role="status">
            {vision === null
              ? 'Checking image support…'
              : 'Image analysis is unavailable. Only configured Gemini can inspect attachments.'}
          </Text>
        )}
        {uploadedImage ? (
          <HStack gap={2} align="center" wrap="wrap">
            <Token
              label={attachedFileName}
              color="blue"
              icon={<Glyph icon={ImageIcon} size="sm" />}
              onRemove={() => {
                selectFile(null);
                setAttachedFileName('Attached image');
              }}
            />
            {/* eslint-disable-next-line @next/next/no-img-element -- local base64 data URI preview cannot use next/image optimizer */}
            <img
              src={uploadedImage}
              alt="Attached image preview"
              className="max-h-20 w-auto rounded-[var(--radius-inner)] border border-[var(--color-border)] object-contain"
            />
          </HStack>
        ) : null}

        <ImageDropzone
          image={uploadedImage}
          isDropzoneVisible={showDropzone || !uploadedImage}
          onSelect={selectFile}
        />
      </VStack>
    </ChatComposerDrawer>
  ) : undefined;

  return (
    <ChatComposer
      value={draft}
      onChange={setDraft}
      onSubmit={(val) => submitMessage(val)}
      onStop={onStopGenerating}
      isStopShown={isProcessing}
      drawer={drawerContent}
      status={
        tooLong
          ? { type: 'error', message: 'Shorten your message to 4,000 characters.' }
          : fileError
            ? { type: 'error', message: fileError }
            : undefined
      }
      headerContext={
        isListening && interimTranscript ? (
          <Text type="supporting" color="accent" maxLines={1}>
            Hearing: {interimTranscript}
          </Text>
        ) : undefined
      }
      input={
        <ChatComposerInput
          handleRef={inputHandleRef}
          label="Message Voxelle"
          value={draft}
          onChange={setDraft}
          placeholder={
            isListening
              ? 'Listening… speak now or type to override'
              : 'Ask Voxelle anything, drop an image, or press / to type…'
          }
          maxRows={6}
          onFiles={(files) => {
            const firstImage = files.find((f) => f.type.startsWith('image/'));
            if (!firstImage) {
              setFileError('Only image files can be attached.');
              return;
            }
            selectFile(firstImage);
          }}
        />
      }
      footerActions={
        <HStack gap={1} align="center">
          <IconButton
            label={showDropzone ? 'Hide image dropzone' : 'Attach image'}
            tooltip={showDropzone ? 'Hide attachment tray' : 'Attach or paste image'}
            icon={<Glyph icon={ImagePlus} size="md" />}
            variant={uploadedImage || showDropzone ? 'secondary' : 'ghost'}
            size="md"
            onClick={() => setShowDropzone((v) => !v)}
          />
          <IconButton
            label={autoSpeak ? 'Mute automatic voice replies' : 'Enable automatic voice replies'}
            tooltip={autoSpeak ? 'Spoken replies on' : 'Spoken replies off'}
            icon={
              autoSpeak ? <Glyph icon={Volume2} size="md" /> : <Glyph icon={VolumeX} size="md" />
            }
            variant="ghost"
            size="md"
            onClick={onToggleAutoSpeak}
          />
        </HStack>
      }
      sendActions={
        <HStack gap={1} align="center">
          {status === 'speaking' ? (
            <Button
              label="Mute"
              icon={<Glyph icon={Square} size="sm" />}
              variant="secondary"
              size="md"
              onClick={onStopSpeaking}
            />
          ) : null}
          <IconButton
            label={isListening ? 'Stop voice input' : 'Start voice input'}
            tooltip={
              !sttSupported
                ? 'Voice input unavailable in this browser'
                : isListening
                  ? 'Stop listening'
                  : 'Start voice input'
            }
            icon={isListening ? <Glyph icon={MicOff} size="md" /> : <Glyph icon={Mic} size="md" />}
            variant={isListening ? 'primary' : 'secondary'}
            size="md"
            isDisabled={!sttSupported || isProcessing}
            onClick={onToggleListening}
          />
        </HStack>
      }
      sendButton={
        <ChatSendButton
          isStopShown={isProcessing}
          onStop={onStopGenerating}
          isDisabled={!canSend}
          onSend={() => submitMessage()}
        />
      }
    />
  );
});
