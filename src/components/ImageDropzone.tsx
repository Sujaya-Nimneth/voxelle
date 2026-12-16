'use client';

import { useState } from 'react';
import { FileInput } from '@astryxdesign/core/FileInput';
import { VStack } from '@astryxdesign/core/Stack';

import { MAX_IMAGE_BYTES, IMAGE_TYPES } from '@/lib/limits';

export function validateAndReadImageFile(
  file: File,
  onSuccess: (dataUrl: string, file: File) => void,
  onError: (msg: string) => void
) {
  if (!IMAGE_TYPES.includes(file.type) || !file.size) {
    onError('Please choose an image file (PNG, JPEG, WebP, or GIF).');
    return;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    onError('Image is too large. Maximum size is 4 MB.');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result === 'string') {
      onError('');
      onSuccess(reader.result, file);
    }
  };
  reader.onerror = () => {
    onError('Could not read the selected image file.');
  };
  reader.readAsDataURL(file);
}

export interface ImageDropzoneProps {
  image: string | null;
  onSelect: (file: File | null) => void;
  isDropzoneVisible?: boolean;
}

export default function ImageDropzone({
  image,
  onSelect,
  isDropzoneVisible = true,
}: ImageDropzoneProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  return (
    <VStack gap={2}>
      {isDropzoneVisible ? (
        <FileInput
          label="Attach image"
          isLabelHidden
          mode="dropzone"
          accept={IMAGE_TYPES.join(',')}
          maxSize={MAX_IMAGE_BYTES}
          value={image ? selectedFile : null}
          width="100%"
          placeholder="Drop an image, click to browse, or paste with ⌘V (max 4 MB)"
          onChange={(files) => {
            if (!files) {
              setSelectedFile(null);
              onSelect(null);
              return;
            }
            const file = Array.isArray(files) ? files[0] : files;
            if (file) {
              setSelectedFile(file);
              onSelect(file);
            }
          }}
        />
      ) : null}
    </VStack>
  );
}
