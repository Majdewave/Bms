import { zipSync } from 'fflate'
import { getInstanceFileBlob, type ImagingInstanceDetail, type ImagingStudyHierarchy } from '@/api/imaging'
import { detectDicomFrameCount, ensureCornerstoneReady } from './DicomViewer'

export interface StudyImageDownload {
  blob: Blob
  fileName: string
}

type RenderInstance = (instance: ImagingInstanceDetail, viewerSessionToken?: string | null) => Promise<Blob[]>

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

const validatePng = async (blob: Blob) => {
  const signature = new Uint8Array(await blob.slice(0, pngSignature.length).arrayBuffer())
  if (
    blob.type !== 'image/png' ||
    !pngSignature.every((byte, index) => signature[index] === byte)
  ) {
    throw new Error('The rendered study image was not a PNG.')
  }
}

const renderInstanceAsPngFrames: RenderInstance = async (instance, viewerSessionToken) => {
  const { core, loader } = await ensureCornerstoneReady()
  const sourceBlob = await getInstanceFileBlob(instance.id, undefined, viewerSessionToken)
  const imageId = loader.wadouri.fileManager.add(sourceBlob)
  const fileIndexMatch = imageId.match(/:(\d+)$/)
  const fileIndex = fileIndexMatch ? Number(fileIndexMatch[1]) : null
  const frameCount = await detectDicomFrameCount(loader, imageId)
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:1024px;height:1024px;overflow:hidden;background:#000'
  document.body.appendChild(host)

  let engine: any = null
  try {
    engine = new core.RenderingEngine(`study-image-download-${crypto.randomUUID()}`)
    const viewportId = 'study-image-download'
    engine.enableElement({
      element: host,
      viewportId,
      type: core.Enums.ViewportType.STACK,
    })
    const viewport = engine.getViewport(viewportId)
    if (!viewport) throw new Error('Could not initialize the image rendering viewport.')

    const images: Blob[] = []
    for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
      const frameImageId = frameCount > 1 ? `${imageId}&frame=${frameIndex + 1}` : imageId
      await viewport.setStack([frameImageId], 0)
      viewport.resetCamera({ resetPan: true, resetZoom: true, resetToCenter: true })
      viewport.render?.()
      engine.render()
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

      const canvas = host.querySelector('canvas')
      if (!canvas || canvas.width === 0 || canvas.height === 0) {
        throw new Error('The rendered study image is unavailable.')
      }
      const png = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          result => result ? resolve(result) : reject(new Error('Could not encode the rendered study image.')),
          'image/png',
        )
      })
      await validatePng(png)
      images.push(png)
    }
    return images
  } finally {
    engine?.destroy()
    host.remove()
    if (fileIndex !== null) loader.wadouri.fileManager.remove(fileIndex)
  }
}

export async function createStudyImageDownload(
  study: ImagingStudyHierarchy,
  renderInstance: RenderInstance = renderInstanceAsPngFrames,
): Promise<StudyImageDownload> {
  const accession = study.accessionNumber.replace(/[^a-zA-Z0-9_-]/g, '_') || study.id
  const imageEntries: Array<{ path: string; blob: Blob }> = []

  for (const [seriesIndex, series] of study.series.entries()) {
    const instances = series.instances.filter(instance => instance.storageStatus === 'LocalAndS3')
    for (const [instanceIndex, instance] of instances.entries()) {
      const frames = await renderInstance(instance, study.viewerSessionToken)
      for (const [frameIndex, blob] of frames.entries()) {
        await validatePng(blob)
        const frameSuffix = frames.length > 1 ? `-frame-${String(frameIndex + 1).padStart(3, '0')}` : ''
        imageEntries.push({
          path: `Series-${seriesIndex}/image-${String(instanceIndex + 1).padStart(3, '0')}${frameSuffix}.png`,
          blob,
        })
      }
    }
  }

  if (imageEntries.length === 0) {
    throw new Error('The study has no viewable images to download.')
  }

  if (imageEntries.length === 1) {
    return {
      blob: imageEntries[0].blob,
      fileName: `imaging-study-${accession}.png`,
    }
  }

  const archiveEntries: Record<string, Uint8Array> = {}
  for (const entry of imageEntries) {
    archiveEntries[entry.path] = new Uint8Array(await entry.blob.arrayBuffer())
  }
  const archive = zipSync(archiveEntries, { level: 6 })
  const archiveBuffer = new ArrayBuffer(archive.byteLength)
  new Uint8Array(archiveBuffer).set(archive)

  return {
    blob: new Blob([archiveBuffer], { type: 'application/zip' }),
    fileName: `imaging-study-${accession}.zip`,
  }
}
