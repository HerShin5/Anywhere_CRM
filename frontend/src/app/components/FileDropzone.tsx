/**
 * 文件页拖放区（react-dropzone 20.2.3 锁版本）：拖文件进来或点选，可多选。
 * 本文件只被 Files 页以 React.lazy 引入，不进主包。只负责收文件，
 * 上传仍走文件页现有管线（同名确认 / 直传 / 分片 / 进度），这里不另开上传通道。
 */
import { useDropzone } from "react-dropzone";

export interface FileDropzoneProps {
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}

export function FileDropzone({ disabled, onFiles }: FileDropzoneProps) {
  const { getRootProps, getInputProps, isDragActive, isDragReject } = useDropzone({
    disabled,
    multiple: true,
    onDrop: (accepted) => { if (accepted.length) onFiles(accepted); },
  });

  return (
    <div
      {...getRootProps()}
      aria-label="拖放上传区：把文件拖到这里，或点击选择文件"
      style={{
        border: `1.5px dashed ${isDragReject ? "var(--danger, #dc2626)" : isDragActive ? "var(--brand, #0071e3)" : "var(--line, #d1d5db)"}`,
        borderRadius: 14,
        padding: "22px 16px",
        textAlign: "center",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.55 : 1,
        background: isDragActive ? "color-mix(in srgb, var(--brand, #0071e3) 7%, transparent)" : "transparent",
        transition: "border-color .15s, background .15s",
      }}
    >
      <input {...getInputProps()} />
      <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: "var(--text, #111827)" }}>
        {isDragActive ? "松手就开始上传" : "把文件拖到这里上传"}
      </p>
      <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--muted, #6b7280)" }}>
        也可以点击选择，可多选；大文件自动分片，同名会先问你
      </p>
    </div>
  );
}
