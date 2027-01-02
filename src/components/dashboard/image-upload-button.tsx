"use client";

import * as React from "react";
import { Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { uploadImageWithVariants } from "@/lib/media/client-image-variants";

interface ImageUploadButtonProps {
  folder: string;
  /** File name prefix, e.g. "cover" or "gallery" (must not start with "logo"). */
  prefix: string;
  label?: string;
  multiple?: boolean;
  onUploaded: (urls: string[]) => void;
}

/** Upload button for venue cover / gallery images. Variants (__w640/__w1080) are made in the browser. */
export function ImageUploadButton({ folder, prefix, label = "Upload", multiple = false, onUploaded }: ImageUploadButtonProps) {
  const { toast } = useToast();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = React.useState(false);

  const handleChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const bad = files.find((f) => !f.type.startsWith("image/"));
    if (bad) {
      toast({ title: "Invalid file", description: "Please select image files only.", variant: "destructive" });
      return;
    }
    const big = files.find((f) => f.size > 25 * 1024 * 1024);
    if (big) {
      toast({ title: "File too large", description: big.name + ": maximum size is 25MB.", variant: "destructive" });
      return;
    }
    setUploading(true);
    const urls: string[] = [];
    try {
      for (const file of files) {
        const result = await uploadImageWithVariants(file, { folder, prefix });
        urls.push(result.url);
      }
      onUploaded(urls);
      toast({ title: "Uploaded", description: urls.length + " image(s) uploaded. Click Save Venue to apply." });
    } catch (error: unknown) {
      if (urls.length) onUploaded(urls);
      toast({
        title: "Upload error",
        description: error instanceof Error ? error.message : "Upload failed",
        variant: "destructive",
      });
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple={multiple}
        className="hidden"
        onChange={handleChange}
      />
      <Button type="button" variant="outline" size="sm" className="h-8 gap-1" disabled={uploading} onClick={() => inputRef.current?.click()}>
        {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
        {label}
      </Button>
    </>
  );
}
