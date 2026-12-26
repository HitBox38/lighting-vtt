import { useEffect, useRef } from "react";

interface FileImageProps {
  file: File;
  alt: string;
  className?: string;
}

/** Shows an image file from this device, without uploading it. */
export function FileImage({ file, alt, className }: FileImageProps) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    image.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img ref={image} alt={alt} className={className} />;
}
