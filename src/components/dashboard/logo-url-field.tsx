"use client";

import * as React from "react";
import { Loader2, Upload, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";

interface LogoUrlFieldProps {
  value: string;
  onChange: (url: string) => void;
  /** Storage folder, e.g. venues/my-ktv */
  folder?: string;
  placeholder?: string;
}

/** Logo URL input with upload to admin-media and a small preview. Leave empty for no logo. */
export function LogoUrlField({ value, onChange, folder = "venues", placeholder = "https://..." }: LogoUrlFieldProps) {
  const { toast } = useToast();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = React.useState(false);
  const [previewFailed, setPreviewFailed] = React.useState(false);

  React.useEffect(() => {
    setPreviewFailed(false);
  }, [value]);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast({ title: "Invalid file", description: "Please select an image file.", variant: "destructive" });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: "File too large", description: "Maximum size is 5MB.", variant: "destructive" });
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("folder", folder);
      fd.append("prefix", "logo");
      const res = await fetch("/api/admin/media/upload", { method: "POST", body: fd });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || "Upload failed");
      onChange(result.url);
      toast({ title: "Uploaded", description: "Logo uploaded. Click Save Venue to apply." });
    } catch (error: unknown) {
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
    <div className="space-y-2">
      <div className="flex gap-2">
        <Input
          value={value || ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="flex-1"
          aria-label="Logo URL"
        />
        <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={handleUpload} />
        <Button
          type="button"
          variant="outline"
          size="icon"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
          title="Upload logo"
          aria-label="Upload logo"
        >
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
        </Button>
        {value ? (
          <Button type="button" variant="outline" size="icon" onClick={() => onChange("")} title="Remove logo" aria-label="Remove logo">
            <X className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
      {value && !previewFailed ? (
        <div className="inline-flex h-16 w-16 items-center justify-center overflow-hidden rounded-lg border bg-neutral-500/90">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={value} alt="Logo preview" className="h-full w-full object-contain p-1" onError={() => setPreviewFailed(true)} />
        </div>
      ) : null}
    </div>
  );
}
