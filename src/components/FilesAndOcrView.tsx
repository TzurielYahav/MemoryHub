import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  Upload,
  FileText,
  Image as ImageIcon,
  CheckCircle2,
  CloudOff,
  ScanText,
  Trash2,
  FolderInput,
  Download,
  RefreshCw,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { WorkspaceFile } from '../types/domain';
import { useWorkspace } from '../context/WorkspaceContext';
import { detectTextDirection, useTranslations } from '../i18n/translations';
import { dataUrlToBlob, isPlaceholderDriveFileId } from '../services/googleDriveService';

interface FilesAndOcrViewProps {
  projectId: string;
  folderId: string | null;
  fileId?: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getShortFileType(file: WorkspaceFile): string {
  const dotIdx = file.name.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < file.name.length - 1) {
    const ext = file.name.slice(dotIdx + 1).trim().toLowerCase();
    if (ext.length <= 10) return ext;
  }

  const mime = (file.mimeType || '').toLowerCase();
  if (mime.includes('wordprocessingml')) return 'docx';
  if (mime.includes('spreadsheetml')) return 'xlsx';
  if (mime.includes('presentationml')) return 'pptx';
  if (mime === 'text/plain') return 'txt';
  if (mime === 'text/markdown') return 'md';
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/svg+xml') return 'svg';

  const subtype = mime.includes('/') ? mime.split('/').pop() || '' : mime;
  const cleaned = subtype.split('+')[0].replace(/^x-/, '').trim();
  return cleaned || 'file';
}

export const FilesAndOcrView: React.FC<FilesAndOcrViewProps> = ({
  projectId,
  folderId,
  fileId,
}) => {
  const {
    state,
    selectedFileId,
    setSelectedFileId,
    setActiveProjectFile,
    uploadWorkspaceFile,
    hydrateFileFromDrive,
    deleteFileToTrash,
    moveItemToLocation,
    syncDriveFiles,
  } = useWorkspace();
  const t = useTranslations(state.settings.language);

  const [uploadingFileName, setUploadingFileName] = useState<string | null>(null);
  const [movingFile, setMovingFile] = useState<WorkspaceFile | null>(null);
  const [isSyncingDrive, setIsSyncingDrive] = useState(false);
  const [isDownloadingFromDrive, setIsDownloadingFromDrive] = useState(false);
  const [driveDownloadError, setDriveDownloadError] = useState<string | null>(null);
  const [driveSyncBanner, setDriveSyncBanner] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attemptedHydrateIdsRef = useRef<Set<string>>(new Set());

  const effectiveFileId = fileId ?? selectedFileId;

  const projectFiles = useMemo(
    () =>
      state.files.filter(
        (f) =>
          !f.isDeleted &&
          f.projectId === projectId &&
          (effectiveFileId ? true : folderId === null || f.folderId === folderId)
      ),
    [state.files, projectId, folderId, effectiveFileId]
  );

  const activeFile = useMemo(
    () => projectFiles.find((f) => f.id === effectiveFileId) || projectFiles[0],
    [projectFiles, effectiveFileId]
  );

  const isUploading = uploadingFileName !== null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const fileList = Array.from(files);
    e.target.value = '';
    try {
      for (let i = 0; i < fileList.length; i++) {
        setUploadingFileName(
          fileList.length > 1
            ? `${fileList[i].name} (${i + 1}/${fileList.length})`
            : fileList[i].name
        );
        await uploadWorkspaceFile(fileList[i], projectId, folderId, null, (placeholder) => {
          setSelectedFileId(placeholder.id);
          setActiveProjectFile({ type: 'file', id: placeholder.id });
        });
      }
    } finally {
      setUploadingFileName(null);
    }
  };

  const isFileLoading = activeFile?.driveSyncStatus === 'syncing' || isDownloadingFromDrive;

  // Automatically download & cache file content from Google Drive if metadata exists (e.g. from Firestore) but dataUrl isn't cached on this device yet
  useEffect(() => {
    setDriveDownloadError(null);
    if (
      !activeFile ||
      activeFile.dataUrl ||
      activeFile.driveSyncStatus === 'syncing' ||
      isPlaceholderDriveFileId(activeFile.driveFileId) ||
      !state.settings.googleAccount.connected ||
      !state.settings.googleAccount.accessToken
    ) {
      return;
    }
    if (attemptedHydrateIdsRef.current.has(activeFile.id)) {
      return;
    }
    attemptedHydrateIdsRef.current.add(activeFile.id);

    let cancelled = false;
    setIsDownloadingFromDrive(true);
    hydrateFileFromDrive(activeFile.id).then((res) => {
      if (cancelled) return;
      setIsDownloadingFromDrive(false);
      if (!res.success && res.error) {
        setDriveDownloadError(res.error);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    activeFile?.id,
    activeFile?.dataUrl,
    activeFile?.driveSyncStatus,
    activeFile?.driveFileId,
    state.settings.googleAccount.connected,
    state.settings.googleAccount.accessToken,
    hydrateFileFromDrive,
  ]);

  const isImage = Boolean(activeFile?.mimeType.startsWith('image/'));
  const isPdf = Boolean(
    activeFile &&
      (activeFile.mimeType === 'application/pdf' ||
        activeFile.name.toLowerCase().endsWith('.pdf'))
  );
  const isPlainText = Boolean(
    activeFile &&
      (activeFile.mimeType.startsWith('text/') ||
        /\.(md|txt|json|csv)$/i.test(activeFile.name))
  );

  // Convert PDF dataUrl into an Object URL so the browser/Electron native PDF viewer renders large PDFs smoothly
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!isPdf || !activeFile?.dataUrl) {
      setPdfBlobUrl(null);
      return;
    }
    let objectUrl: string | null = null;
    try {
      const { blob } = dataUrlToBlob(activeFile.dataUrl);
      const pdfBlob =
        blob.type === 'application/pdf'
          ? blob
          : new Blob([blob], { type: 'application/pdf' });
      objectUrl = URL.createObjectURL(pdfBlob);
      setPdfBlobUrl(objectUrl);
    } catch {
      setPdfBlobUrl(activeFile.dataUrl);
    }
    return () => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [isPdf, activeFile?.id, activeFile?.dataUrl]);

  return (
    <div>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={handleFileChange}
        className="hidden"
      />

      {activeFile ? (
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5 shadow-2xs">
          {/* File Header Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 shrink-0">
                {isImage ? (
                  <ImageIcon className="w-5 h-5" />
                ) : (
                  <FileText className="w-5 h-5" />
                )}
              </div>
              <div className="min-w-0">
                <h4
                  dir={detectTextDirection(activeFile.name)}
                  className="font-bold text-base text-slate-900 dark:text-white truncate"
                >
                  {activeFile.name}
                </h4>
                <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-slate-500">
                  <span>{getShortFileType(activeFile)}</span>
                  <span>•</span>
                  <span>{formatBytes(activeFile.sizeBytes)}</span>
                  <span>•</span>
                  {isFileLoading ? (
                    <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-medium">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Syncing...
                    </span>
                  ) : activeFile.driveSyncStatus === 'synced' &&
                    !isPlaceholderDriveFileId(activeFile.driveFileId) ? (
                    <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      In Drive
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-slate-400 dark:text-slate-500 font-medium">
                      <CloudOff className="w-3.5 h-3.5" />
                      Not in Drive
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              {activeFile.driveWebViewLink && (
                <a
                  href={activeFile.driveWebViewLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 sm:gap-1.5 px-2 py-1 sm:px-3 sm:py-1.5 rounded-lg sm:rounded-xl text-[11px] sm:text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 transition"
                  title="Open in Google Drive"
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  <span className="sm:hidden">Drive</span>
                  <span className="hidden sm:inline">Open in Google Drive</span>
                </a>
              )}

              <button
                disabled={isSyncingDrive || !state.settings.googleAccount.connected}
                onClick={async () => {
                  setIsSyncingDrive(true);
                  setDriveSyncBanner(null);
                  const res = await syncDriveFiles();
                  setIsSyncingDrive(false);
                  setDriveSyncBanner(`Synced with Google Drive: ${res.uploaded} uploaded, ${res.downloaded} downloaded.`);
                }}
                className="inline-flex items-center gap-1 sm:gap-1.5 px-2 py-1 sm:px-3 sm:py-1.5 rounded-lg sm:rounded-xl text-[11px] sm:text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition disabled:opacity-50"
                title="Sync files with Google Drive (/MemoryHub) across devices"
              >
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isSyncingDrive ? 'animate-spin' : ''}`} />
                <span className="sm:hidden">Sync</span>
                <span className="hidden sm:inline">Sync Drive</span>
              </button>

              {activeFile.dataUrl && (
                <a
                  href={activeFile.dataUrl}
                  download={activeFile.name}
                  className="inline-flex items-center gap-1 sm:gap-1.5 px-2 py-1 sm:px-3 sm:py-1.5 rounded-lg sm:rounded-xl text-[11px] sm:text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                  title="Download"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span className="sm:hidden">Save</span>
                  <span className="hidden sm:inline">Download</span>
                </a>
              )}

              <button
                onClick={() => setMovingFile(activeFile)}
                className="p-1 sm:p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                title={t.project.moveItem}
              >
                <FolderInput className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </button>

              <button
                onClick={() => deleteFileToTrash(activeFile.id)}
                className="p-1 sm:p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600"
                title="Move to Trash (also moves to Google Drive Trash)"
              >
                <Trash2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </button>
            </div>
          </div>

          {driveSyncBanner && (
            <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs flex items-center justify-between">
              <span>{driveSyncBanner}</span>
              <button onClick={() => setDriveSyncBanner(null)} className="text-slate-400 hover:text-slate-600">×</button>
            </div>
          )}

          {/* Full Loading Screen while the newly added file is uploading / loading */}
          {isFileLoading ? (
            <div className="min-h-[420px] rounded-xl border border-dashed border-indigo-200 dark:border-indigo-800 bg-slate-50/80 dark:bg-slate-950/50 flex flex-col items-center justify-center p-10 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shadow-2xs">
                <Loader2 className="w-6 h-6 animate-spin" />
              </div>
              <div className="space-y-1 max-w-md">
                <h5
                  dir={detectTextDirection(activeFile.name)}
                  className="font-semibold text-sm text-slate-900 dark:text-white truncate"
                >
                  Loading "{activeFile.name}"...
                </h5>
                <p className="text-xs text-slate-500">
                  {formatBytes(activeFile.sizeBytes)} &bull;{' '}
                  {isDownloadingFromDrive
                    ? 'Downloading file from Google Drive and caching it locally for offline viewing...'
                    : state.settings.googleAccount.connected
                    ? 'Caching locally and uploading to Google Drive. Your file will appear here automatically once ready.'
                    : 'Preparing file and saving to your local workspace...'}
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Native PDF Viewer */}
              {isPdf && (
                pdfBlobUrl ? (
                  <div className="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950">
                    <iframe
                      src={pdfBlobUrl}
                      title={activeFile.name}
                      className="w-full h-[78vh] min-h-[560px] bg-white"
                    />
                  </div>
                ) : (
                  <div className="p-8 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 text-center space-y-3">
                    <FileText className="w-8 h-8 text-slate-400 mx-auto" />
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      {driveDownloadError ||
                        'This PDF is stored in Google Drive and not cached on this device yet.'}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {activeFile.driveFileId && state.settings.googleAccount.connected && (
                        <button
                          type="button"
                          onClick={async () => {
                            setDriveDownloadError(null);
                            setIsDownloadingFromDrive(true);
                            const res = await hydrateFileFromDrive(activeFile.id);
                            setIsDownloadingFromDrive(false);
                            if (!res.success && res.error) {
                              setDriveDownloadError(res.error);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Load PDF from Google Drive
                        </button>
                      )}
                      {activeFile.driveWebViewLink && (
                        <a
                          href={activeFile.driveWebViewLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold transition"
                        >
                          <ExternalLink className="w-3.5 h-3.5" /> Open PDF in Google Drive
                        </a>
                      )}
                    </div>
                  </div>
                )
              )}

              {/* Image Preview */}
              {isImage && (
                activeFile.dataUrl ? (
                  <div className="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 flex justify-center">
                    <img
                      src={activeFile.dataUrl}
                      alt={activeFile.name}
                      className="max-h-[75vh] object-contain rounded-lg"
                    />
                  </div>
                ) : (
                  <div className="p-8 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 text-center space-y-3">
                    <ImageIcon className="w-8 h-8 text-slate-400 mx-auto" />
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      {driveDownloadError ||
                        'This image is stored in Google Drive and not cached on this device yet.'}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {activeFile.driveFileId && state.settings.googleAccount.connected && (
                        <button
                          type="button"
                          onClick={async () => {
                            setDriveDownloadError(null);
                            setIsDownloadingFromDrive(true);
                            const res = await hydrateFileFromDrive(activeFile.id);
                            setIsDownloadingFromDrive(false);
                            if (!res.success && res.error) {
                              setDriveDownloadError(res.error);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Load Image from Google Drive
                        </button>
                      )}
                      {activeFile.driveWebViewLink && (
                        <a
                          href={activeFile.driveWebViewLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold transition"
                        >
                          <ExternalLink className="w-3.5 h-3.5" /> Open Image in Google Drive
                        </a>
                      )}
                    </div>
                  </div>
                )
              )}

              {/* Plain Text File Viewer */}
              {isPlainText && (
                <div className="space-y-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                    <FileText className="w-4 h-4" />
                    File Contents
                  </span>
                  <div
                    dir={detectTextDirection(activeFile.extractedText)}
                    className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-200 font-mono whitespace-pre-wrap leading-relaxed max-h-[540px] overflow-y-auto"
                  >
                    {activeFile.extractedText || 'Empty text file.'}
                  </div>
                </div>
              )}

              {/* Legacy extracted text (collapsible) only if an older binary file already had OCR text */}
              {!isPlainText && activeFile.extractedText && (
                <details className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 p-3">
                  <summary className="cursor-pointer text-xs font-semibold text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5">
                    <ScanText className="w-3.5 h-3.5 text-indigo-500" />
                    Saved Extracted Text
                  </summary>
                  <div
                    dir={detectTextDirection(activeFile.extractedText)}
                    className="mt-2 p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 font-mono whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto"
                  >
                    {activeFile.extractedText}
                  </div>
                </details>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="p-12 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center space-y-3">
          <p className="text-slate-500 text-sm">
            No file selected or uploaded in this folder yet.
          </p>
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-xs transition disabled:opacity-50"
          >
            {isUploading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Upload className="w-3.5 h-3.5" />
            )}
            {isUploading ? `Uploading ${uploadingFileName}...` : 'Upload PDF / Image / Doc'}
          </button>
        </div>
      )}

      {/* Move File Modal (FR-1.4) */}
      {movingFile && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full p-5 border border-slate-200 dark:border-slate-800 shadow-xl">
            <h3 className="font-semibold text-base mb-3">
              Move "{movingFile.name}" to Project / Folder
            </h3>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {state.projects
                .filter((p) => !p.isDeleted)
                .map((proj) => (
                  <div key={proj.id} className="space-y-1">
                    <button
                      onClick={() => {
                        moveItemToLocation('file', movingFile.id, proj.id, null);
                        setMovingFile(null);
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium"
                    >
                      {proj.name} (Root)
                    </button>
                    {state.subfolders
                      .filter((sf) => !sf.isDeleted && sf.projectId === proj.id)
                      .map((sf) => (
                        <button
                          key={sf.id}
                          onClick={() => {
                            moveItemToLocation('file', movingFile.id, proj.id, sf.id);
                            setMovingFile(null);
                          }}
                          className="w-full text-left pl-7 pr-3 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-xs text-slate-600 dark:text-slate-400"
                        >
                          ↳ {sf.icon} {sf.name}
                        </button>
                      ))}
                  </div>
                ))}
            </div>
            <div className="mt-4 flex justify-end">
              <button
                onClick={() => setMovingFile(null)}
                className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
