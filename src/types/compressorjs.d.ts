declare module 'compressorjs' {
  interface CompressorOptions {
    quality?: number
    maxWidth?: number
    maxHeight?: number
    convertSize?: number
    /** 输出 MIME 类型（compressorjs 真实支持，如 image/jpeg） */
    mimeType?: string
    /** 是否按 EXIF 方向自动校正（compressorjs 支持） */
    checkOrientation?: boolean
    /** 是否保留 EXIF 信息（compressorjs 支持） */
    retainExif?: boolean
    success?: (file: File | Blob) => void
    error?: (err: Error) => void
  }
  export default class Compressor {
    constructor(file: File | Blob, options?: CompressorOptions)
  }
}
