import { tools } from './videoFinish'
import { soundBed } from './videoSounds'
import { duckUnder } from './studioVoice'

// Adds a nasheed to a video that is already made, without making it again:
// the picture is copied as it is (seconds, not minutes), and only the sound
// is new. A voice in the video stays in front; the nasheed is soft under it
// and comes up when the voice is quiet. A video with no sound gets the
// nasheed on its own.
// The sound of a video kept on its own (as a small WAV file), so a nasheed
// added later can be taken off again or swapped.
export function wavOf(buf) {
  if (!buf) return null
  const ch = Math.min(2, buf.numberOfChannels); const rate = buf.sampleRate; const n = buf.length
  const data = new DataView(new ArrayBuffer(44 + n * ch * 2))
  const str = (o, t) => { for (let i = 0; i < t.length; i += 1) data.setUint8(o + i, t.charCodeAt(i)) }
  str(0, 'RIFF'); data.setUint32(4, 36 + n * ch * 2, true); str(8, 'WAVE'); str(12, 'fmt ')
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true); data.setUint32(24, rate, true)
  data.setUint32(28, rate * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true); str(36, 'data'); data.setUint32(40, n * ch * 2, true)
  const chans = Array.from({ length: ch }, (_, c) => buf.getChannelData(c))
  let o = 44
  for (let i = 0; i < n; i += 1) for (let c = 0; c < ch; c += 1) { const v = Math.max(-1, Math.min(1, chans[c][i])); data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2 }
  return new Blob([data.buffer], { type: 'audio/wav' })
}

// The same picture with a different sound: the plain sound kept when a
// nasheed went in (your voice, the AI voice), or none at all.
export async function replaceSound(videoBlob, soundBlob, onProgress) {
  const mb = await tools()
  const input = new mb.Input({ source: new mb.BlobSource(videoBlob), formats: mb.ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error('That video could not be read')
  const seconds = await input.computeDuration()
  let sound = null
  if (soundBlob) { try { sound = await new OfflineAudioContext(2, 48000, 48000).decodeAudioData(await soundBlob.arrayBuffer()) } catch { sound = null } }
  const target = new mb.BufferTarget()
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target })
  const picture = new mb.EncodedVideoPacketSource(track.codec)
  output.addVideoTrack(picture, track.rotation ? { rotation: track.rotation } : {})
  let audio = null
  if (sound) { audio = new mb.AudioBufferSource({ codec: 'aac', bitrate: 128000 }); output.addAudioTrack(audio) }
  await output.start()
  if (audio) { await audio.add(sound); audio.close() }
  const config = await track.getDecoderConfig()
  const sink = new mb.EncodedPacketSink(track)
  let first = true
  for await (const packet of sink.packets()) {
    await picture.add(packet, first ? { decoderConfig: config } : undefined)
    first = false
    onProgress?.(Math.min(1, packet.timestamp / Math.max(0.1, seconds)))
  }
  picture.close()
  await output.finalize()
  onProgress?.(1)
  return { blob: new Blob([target.buffer], { type: 'video/mp4' }), seconds }
}

export async function withNasheed(videoBlob, nasheedBlob, start = 0, onProgress) {
  const mb = await tools()
  const input = new mb.Input({ source: new mb.BlobSource(videoBlob), formats: mb.ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error('That video could not be read')
  const seconds = await input.computeDuration()
  // The sound already in the video (your voice, the AI voice, the opening).
  let voice = null
  if (await input.getPrimaryAudioTrack()) {
    try { voice = await new OfflineAudioContext(2, 48000, 48000).decodeAudioData(await videoBlob.arrayBuffer()) } catch { voice = null }
  }
  onProgress?.(0.1)
  const bed = await soundBed(nasheedBlob, start, seconds)
  const sound = voice ? duckUnder(voice, bed) : bed
  onProgress?.(0.3)
  const target = new mb.BufferTarget()
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target })
  const picture = new mb.EncodedVideoPacketSource(track.codec)
  output.addVideoTrack(picture, track.rotation ? { rotation: track.rotation } : {})
  const audio = new mb.AudioBufferSource({ codec: 'aac', bitrate: 128000 })
  output.addAudioTrack(audio)
  await output.start()
  await audio.add(sound); audio.close()
  const config = await track.getDecoderConfig()
  const sink = new mb.EncodedPacketSink(track)
  let first = true
  for await (const packet of sink.packets()) {
    await picture.add(packet, first ? { decoderConfig: config } : undefined)
    first = false
    onProgress?.(0.3 + 0.7 * Math.min(1, packet.timestamp / Math.max(0.1, seconds)))
  }
  picture.close()
  await output.finalize()
  onProgress?.(1)
  return { blob: new Blob([target.buffer], { type: 'video/mp4' }), seconds, plain: voice ? wavOf(voice) : null }
}
