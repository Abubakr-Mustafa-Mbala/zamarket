import { forBioApps } from '../../lib/captionFor'
import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../lib/auth'
import { money } from '../../lib/format'
import { Loading, Modal, useToast } from '../../components/ui'
import { withNasheed, replaceSound } from '../../lib/videoNasheed'
import { cardStart, knowsCard } from '../../lib/shareKit'
import { GiveForm, GivenList } from '../../components/GiveToAffiliates'
import { openMic } from '../../lib/studioVoice'
import { playEffects, hasOpening } from '../../lib/videoFx'
import { AI_VOICES, AI_TONES, aiVoiceOver } from '../../lib/aiVoice'
import { placeVoice } from '../../lib/voiceAlign'
import { hearTalk, editTalk, planSlides, shapeTalk, captionBites } from '../../lib/talkEdit'
import { videoParts, sceneFrom, closingLine, voiceFor, loadPhotos, endCard, drawFrame, recordVideo, videoLength, heldTime, voiceController, setPace, pace, PACES, MOTIONS, defaultMotion, setMotion, MARKET_TOPICS, applyPhotoMatch, adCut, sceneImages, explainScenes, tourScenes, showroomScenes, showroomFit, pitchScenes, sceneSeconds, W, H } from '../../lib/listingVideo'
import { rankFeatures, vehicleOf, vehicleTitle } from '../../lib/vehicle'
import { loadDealDishes } from '../../lib/lunchData'
import { fromPrice, upcomingMenu } from '../../lib/lunch'
import { startVideo, keepVideo, subscribeVideos, removeVideo, retryVideo, cancelVideo, markSeen } from '../../lib/videoJobs'
import { fastEncoder } from '../../lib/fastEncoder'
import { wantsRing } from '../../lib/showroom'
import { matchPhotos, cachedMatch } from '../../lib/photoMatch'
import { readyShowroom } from '../../lib/showroom'
import { askAssist } from '../../lib/aiAssist'
import { listSounds, addSound, addSoundFromLink, removeSound, savedChoice, saveChoice, soundBlob, soundWave } from '../../lib/videoSounds'
import { DEAL_COLS } from '../public/Lunch'
import { uploadBlob } from '../../lib/photos'
import { lunchOfferFacts } from '../../lib/lunchPoster'
import '../../motors.css'

// Faceless videos from what is already on the site. Pick a car, a product or
// a lunch plan; the video is made from its own photos and details, ending on
// the link and a QR code. Record it silent (add music or a voice in TikTok or
// CapCut) or talk over it while it records, reading the script shown.
const KINDS = [['vehicle', 'Cars'], ['product', 'Products'], ['lunch', 'Lunch plans'], ['market', 'Marketplace']]

// On phones, the share sheet is the reliable way to keep a video: it offers
// "Save to gallery"/Files, TikTok, WhatsApp and Facebook directly.
const canShareFile = (file) => { try { return !!file && !!navigator.canShare?.({ files: [file] }) } catch { return false } }
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))
// A short soft tick for each number of the countdown.
function tick(high) {
  try {
    const A = window.AudioContext || window.webkitAudioContext
    const a = tick.ctx || (tick.ctx = new A())
    const o = a.createOscillator(); const g = a.createGain()
    o.frequency.value = high ? 1320 : 880; g.gain.setValueAtTime(0.18, a.currentTime); g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.18)
    o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + 0.2)
  } catch { /* no sound */ }
  try { navigator.vibrate?.(high ? 120 : 40) } catch { /* ignore */ }
}
const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`

const shareFile = async (file) => { try { await navigator.share({ files: [file], title: 'ZaMarket video' }) } catch { /* closed */ } }
// Phones that can build a video frame by frame (fast, and it carries on when
// you leave the page). Others record in real time, as before.
const pickAudio = () => ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'].find((m) => { try { return MediaRecorder.isTypeSupported(m) } catch { return false } }) || ''

// affiliate: an approved affiliate making videos of live listings to promote.
// Same videos and the ZaMarket brand, with THEIR link (their code), so every
// sale is credited to them. The AI voice (and the helpers that listen to a
// recording) stay with the team: an affiliate asks for it.
export default function VideoMaker({ affiliate = false }) {
  const toast = useToast()
  const { profile, settings } = useAuth()
  const [kind, setKind] = useState(affiliate ? 'product' : 'vehicle')
  // The team making a video an affiliate asked for: the link carries THEIR code.
  const [asFor, setAsFor] = useState(null)
  const today = PLAN[new Date().getDay()]
  const planned = useRef(null) // what Today's post asked for, applied once the list loads
  const [skipped, setSkipped] = useState([])
  const [items, setItems] = useState(null)
  const [pick, setPick] = useState(null)
  const [busy, setBusy] = useState('')
  const [progress, setProgress] = useState(0)
  const [stage, setStage] = useState('')
  const [secs, setSecs] = useState(() => { try { return Number(localStorage.getItem('zm-video-pace')) || 4 } catch { return 4 } })
  setPace(secs)
  const [scene, setScene] = useState(0)
  const [count, setCount] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const ctrl = useRef(null)
  const [videos, setVideos] = useState([])
  // Background sound for videos without a voice (your own nasheeds).
  const [sounds, setSounds] = useState([])
  const [sound, setSoundState] = useState(savedChoice)
  useEffect(() => { listSounds().then(setSounds) }, [])
  const setSound = (c) => { setSoundState(c); saveChoice(c) }
  const chosen = sound?.id ? sounds.find((x) => x.id === sound.id) : null
  // A sound added on another phone: fetched from the online folder when chosen.
  const [fetching, setFetching] = useState(false)
  useEffect(() => {
    if (!chosen || chosen.blob) return
    setFetching(true)
    soundBlob(chosen).then((blob) => setSounds((list) => list.map((x) => (x.id === chosen.id ? { ...x, blob } : x))), (e) => toast(e.message, true)).finally(() => setFetching(false))
  }, [chosen?.id, chosen?.blob])
  const music = chosen?.blob ? chosen : null
  // Whether this phone can build videos quickly (checked once, remembered).
  const [fastWay, setFastWay] = useState(undefined)
  useEffect(() => { fastEncoder().then(setFastWay, () => setFastWay(null)) }, [videos.some((v) => v.slow)])
  const fast = () => !!fastWay
  useEffect(() => subscribeVideos(setVideos), [])
  useEffect(() => { if (!document.hidden) markSeen() }, [videos])
  const canvas = useRef(null)
  const playing = useRef(0)

  useEffect(() => {
    setItems(null); setPick(null)
    if (kind === 'market') {
      Promise.all([
        supabase.from('public_products').select('name,images,category,vendor_id,offering_type,price,commission_type,commission_value').eq('status', 'published').order('created_at', { ascending: false }).limit(80),
        supabase.from('meal_deals').select('cover_url').eq('status', 'published'),
      ]).then(([{ data: ps }, { data: ds }]) => {
        const first = (list) => [...new Set((list || []).map((p) => (p.images || [])[0]).filter(Boolean))]
        const cars = first((ps || []).filter((p) => p.offering_type === 'vehicle')).slice(0, 8)
        // Goods and food apart (never mixed in one scene), and goods taken in
        // turn from each seller, so no single seller fills the video.
        const isFood = (p) => /food|cake|lunch|meal|snack|drink|bak/i.test(p.category || '')
        const turnBySeller = (list) => {
          const by = new Map(); for (const p of list) { const k = p.vendor_id || 'zm'; if (!by.has(k)) by.set(k, []); by.get(k).push(p) }
          const lanes = [...by.values()]; const out = []
          for (let i = 0; lanes.some((l) => l[i]); i += 1) for (const l of lanes) if (l[i]) out.push(l[i])
          return out
        }
        const products = first(turnBySeller((ps || []).filter((p) => p.offering_type !== 'vehicle' && !isFood(p)))).slice(0, 10)
        const food = first(turnBySeller((ps || []).filter((p) => p.offering_type !== 'vehicle' && isFood(p)))).slice(0, 6)
        const lunch = (ds || []).map((d) => d.cover_url).filter(Boolean).slice(0, 4)
        // What a sale typically pays an affiliate today (the middle value
        // across the shop's products), for the recruiting video's example.
        const pays = (p) => (p.commission_type === 'fixed' ? Number(p.commission_value) : Number(p.price) * Number(p.commission_value) / 100) || 0
        const shopPays = (ps || []).filter((p) => p.offering_type !== 'vehicle').map(pays).filter((x) => x > 0).sort((a, b) => a - b)
        const typicalCommission = shopPays.length ? shopPays[Math.floor(shopPays.length / 2)] : 0
        const carCommission = (ps || []).some((p) => p.offering_type === 'vehicle' && pays(p) > 0)
        // A real example for the affiliate video: the car that pays most today.
        const best = (ps || []).filter((p) => p.offering_type === 'vehicle' && pays(p) > 0).sort((a, b) => pays(b) - pays(a))[0]
        const carExample = best ? { name: best.name, pays: pays(best), photo: (Array.isArray(best.images) ? best.images : []).find((u) => typeof u === 'string') || null } : null
        setItems(MARKET_TOPICS.map(([topic, name, desc, url]) => ({ id: topic, slug: `zamarket-${topic}`, topic, name, desc, link: url, cars, products, food, lunch, typicalCommission, carCommission, carExample, images: [...products, ...cars, ...lunch].slice(0, 1) })))
      }, () => setItems([]))
      return
    }
    if (kind === 'lunch') {
      // The same columns the lunch page reads (the database does not hand out
      // every column of a lunch plan, so '*' came back empty).
      ;supabase.from('meal_deals').select(DEAL_COLS).eq('status', 'published').then(async ({ data, error }) => {
        if (error) { console.warn('[video] lunch plans', error); setItems([]); return }
        const list = await Promise.all((data || []).map(async (d) => {
          const dishes = await loadDealDishes(d)
          const [{ data: v }, { data: avail }] = await Promise.all([
            supabase.from('public_vendors').select('business_name').eq('id', d.vendor_id).maybeSingle(),
            supabase.rpc('meal_availability', { p_deal: d.id, p_days: 24 }).then((x) => x, () => ({ data: [] })),
          ])
          const from = fromPrice(dishes, d)
          // The real menu and package prices, as on the poster and the booking page.
          const menu = upcomingMenu({ deal: d, products: dishes, availability: avail || [], days: 21 })
          const facts = lunchOfferFacts({ deal: d, menu, from })
          const offer = {
            week: facts.week.map((w) => ({ label: w.label, dish: w.dish?.name || '', photo: w.dish?.images?.[0] || null })),
            pkgs: facts.pkgs.map((p) => ({ title: p.title, total: p.total, days: p.days, saving: p.saving })),
            next: facts.next, cutoff: facts.cutoff, window: facts.window,
          }
          return { ...d, name: d.title, dishList: dishes, from, offer, vendor_name: v?.business_name, images: [d.cover_url].filter(Boolean) }
        }))
        setItems(list)
      })
      return
    }
    let q = supabase.from('public_products').select('*').eq('status', 'published').order('created_at', { ascending: false }).limit(80)
    q = kind === 'vehicle' ? q.eq('offering_type', 'vehicle') : q.neq('offering_type', 'vehicle')
    q.then(({ data }) => setItems((data || []).filter((p) => (p.images || []).length)))
  }, [kind])

  useEffect(() => {
    const p = planned.current
    if (!p || !items || p.kind !== kind) return
    planned.current = null
    // An affiliate's request: open exactly that listing (a car is in Cars).
    if (p.id) {
      const hit = items.find((x) => x.id === p.id)
      if (hit) { setPick(hit); return }
      if (kind === 'product') { planned.current = { ...p, kind: 'vehicle' }; setKind('vehicle'); return }
      toast('That listing is not live any more', true); return
    }
    const it = nextFor(items, p, p.skip || [])
    if (!it) { toast(p.food ? 'No food or cakes listed yet: pick any product' : 'Nothing to pick here yet', true); return }
    if (p.style) chooseStyle(p.style)
    chooseShort(!!p.short)
    setPick(it)
  }, [items, kind])
  const makeToday = (again = false) => {
    const skip = again && pick ? [...skipped, pick.id] : []
    setSkipped(skip)
    planned.current = { ...today, skip }
    if (kind === today.kind && items) { setPick(null); setItems([...items]) } else setKind(today.kind)
  }
  const suggestedId = useMemo(() => (items?.length > 1 ? nextFor(items, { kind })?.id : null), [items, kind])
  const begin = (s) => { markUsed(pick?.id); return startVideo(s) }
  const code = asFor?.code || profile?.partner?.code
  // An affiliate's video always carries their short link (/r/<code>/<name>),
  // whatever it is about, so a sale from the video is credited to them.
  const link = pick ? (kind === 'market' ? pick.link
    : code ? `https://zamarket.shop/r/${encodeURIComponent(String(code).toLowerCase())}/${encodeURIComponent(pick.slug || pick.id)}`
    : kind === 'lunch' ? `https://zamarket.shop/lunch/${pick.slug}`
    : kind === 'vehicle' && pick.slug ? `https://zamarket.shop/car/${encodeURIComponent(pick.slug)}`
    : `https://zamarket.shop/p/${pick.slug || pick.id}`) : ''
  // The seller's name shows only if you choose it, per seller: by default the
  // video shows only ZaMarket.
  const [named, setNamed] = useState(() => { try { return new Set(JSON.parse(localStorage.getItem('zm-video-named') || '[]')) } catch { return new Set() } })
  const sellerName = kind === 'market' || kind === 'vehicle' ? '' : String(pick?.vendor_name || '').trim()
  const sellerKey = pick ? String(pick.vendor_id || sellerName) : ''
  // A lunch video names the cook (with the plan's own words about them) unless
  // you switch it off: people trust a lunch when they know who cooks it.
  const lunchNamed = kind === 'lunch'
  const showSeller = !!sellerName && (lunchNamed ? !named.has(`hide:${sellerKey}`) : named.has(sellerKey))
  const nameSeller = (on) => {
    const n = new Set(named)
    if (lunchNamed) { if (on) n.delete(`hide:${sellerKey}`); else n.add(`hide:${sellerKey}`) } else if (on) n.add(sellerKey); else n.delete(sellerKey)
    setNamed(n); try { localStorage.setItem('zm-video-named', JSON.stringify([...n])) } catch { /* ignore */ }
  }
  // Cars and products: an advert, or an "Explain it" video that teaches.
  const [style, setStyle] = useState(() => { try { return localStorage.getItem('zm-video-style') || 'ad' } catch { return 'ad' } })
  const chooseStyle = (v) => { setStyle(v); try { localStorage.setItem('zm-video-style', v) } catch { /* ignore */ } }
  const explaining = style === 'explain' && (kind === 'product' || kind === 'vehicle')
  // "Sell it": the AI writes a persuasive advert from the real facts.
  const pitching = style === 'pitch' && (kind === 'product' || kind === 'vehicle')
  // "Photo tour" (cars): every photo, whole, with short labels; no explaining.
  const touring = style === 'tour' && kind === 'vehicle'
  // "Showroom" (cars): the car in a drawn showroom; you walk round it and get in.
  // The showroom, and its tour: mostly pictures, only the key features named.
  const roomTour = style === 'roomtour' && kind === 'vehicle'
  const roomy = (style === 'room' || roomTour) && kind === 'vehicle'
  const shownStyle = (style === 'tour' || style === 'room' || style === 'roomtour') && kind !== 'vehicle' ? 'ad' : style
  // The walk reads best at 3 seconds a scene; its pace is kept on its own.
  // The tour takes its time: 5 seconds, so each photo can be looked at.
  const paceKey = roomTour ? 'zm-video-pace-roomtour' : roomy ? 'zm-video-pace-room' : 'zm-video-pace'; const usual = roomTour ? 5 : roomy ? 3 : 4
  useEffect(() => { try { setSecs(Number(localStorage.getItem(paceKey)) || usual) } catch { setSecs(usual) } }, [paceKey, usual])
  // How a lunch video opens (remembered on this phone).
  const [opening, setOpening] = useState(() => { try { return localStorage.getItem('zm-video-opening-v2') || 'busy' } catch { return 'busy' } })
  const chooseOpening = (v) => { setOpening(v); try { localStorage.setItem('zm-video-opening-v2', v) } catch { /* ignore */ } }
  // The cook's scene in a lunch video: a picture chosen for videos (kept for
  // the plan, separate from the real kitchen photos on the lunch page), and
  // warm words about the cook written by the AI from the "Who cooks" box
  // (only their name is used as written). Until the AI answers, a line built
  // from the same facts is used.
  const [cookPics, setCookPics] = useState(null)
  const cookPhoto = kind === 'lunch' && pick ? ((cookPics || settings?.video_cook_pictures || {})[pick.id] || '') : ''
  const [praise, setPraise] = useState('')
  const praiseKey = kind === 'lunch' && pick && showSeller && pick.about_cook ? `zm-cook-praise-${pick.id}-${String(pick.about_cook).length}` : ''
  useEffect(() => {
    setPraise('')
    if (!praiseKey) return undefined
    try { const had = localStorage.getItem(praiseKey); if (had) { setPraise(had); return undefined } } catch { /* ignore */ }
    let live = true
    askAssist({ task: 'cook_praise', deal_id: pick.id }).then((r) => {
      if (!live || !r?.praise) return
      setPraise(r.praise); try { localStorage.setItem(praiseKey, r.praise) } catch { /* ignore */ }
    }, () => {})
    return () => { live = false }
  }, [praiseKey])
  const subject = useMemo(() => {
    const base = named0()
    return base && kind === 'lunch' ? { ...base, opening, cook_photo: cookPhoto || null, cook_praise: showSeller ? praise : '' } : base
    function named0() {
    if (!pick || showSeller || !sellerName) return pick
    const esc = sellerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const scrub = (x) => (typeof x === 'string' ? x.replace(new RegExp(`\\s*(?:by|from|·|-|–)?\\s*${esc}(?:['’]s)?`, 'gi'), '').trim() : x)
    return { ...pick, vendor_name: '', title: scrub(pick.title), name: scrub(pick.name) || pick.name, tagline: scrub(pick.tagline) }
    }
  }, [pick, showSeller, sellerName, kind, opening, cookPhoto, praise])
  const parts = useMemo(() => (subject ? videoParts(subject, kind, link) : null), [subject, kind, link])
  // A ZaMarket video (sellers, affiliates, shoppers) is written by us: when
  // its script changes, an arrangement kept from the old script is dropped,
  // so the new words and scenes always show.
  const scriptMark = useMemo(() => {
    if (kind !== 'market' || !parts) return ''
    const t = JSON.stringify(parts.starter.map((x) => [x.type, x.kicker, x.line, x.lines, x.sub, x.say]))
    let h = 0; for (let i = 0; i < t.length; i += 1) h = (h * 31 + t.charCodeAt(i)) | 0
    return `-s${(h >>> 0).toString(36)}`
  }, [kind, parts])
  const draftKey = pick ? `zm-video-v11-${kind}-${pick.id}${scriptMark}${showSeller ? '-named' : ''}${kind === 'lunch' ? `-${opening}${cookPhoto ? '-p' : ''}${praise ? '-a' : ''}` : ''}${explaining ? '-explain' : pitching ? '-pitch' : touring ? '-tour' : roomTour ? '-roomtour' : roomy ? '-room' : ''}` : ''
  const [editing, setEditing] = useState(false)
  const [motion, setMotionState] = useState(() => defaultMotion(kind))
  // The full video, or the ~30-second ad cut of it.
  const [short, setShort] = useState(() => { try { return localStorage.getItem('zm-video-ad') === '1' } catch { return false } })
  // Studio voice (cleaned and shaped) or the voice exactly as recorded.
  const [studio, setStudio] = useState(() => { try { return localStorage.getItem('zm-video-studio') !== '0' } catch { return true } })
  const chooseStudio = (v) => { setStudio(v); try { localStorage.setItem('zm-video-studio', v ? '1' : '0') } catch { /* ignore */ } }
  // The ticking clock under the 12:30 opening: on unless you turn it off.
  // Sound effects are off unless you switch them on.
  const [ticks, setTicks] = useState(() => { try { return localStorage.getItem('zm-video-sfx') !== '0' } catch { return true } })
  const chooseTicks = (v) => { setTicks(v); try { localStorage.setItem('zm-video-sfx', v ? '1' : '0') } catch { /* ignore */ } }
  // The AI voice: which voice and how it sounds, remembered on this phone.
  const [aiVoice, setAiVoice] = useState(() => { try { return localStorage.getItem('zm-video-ai-voice') || 'marin' } catch { return 'marin' } })
  const [aiTone, setAiTone] = useState(() => { try { return localStorage.getItem('zm-video-ai-tone') || 'warm' } catch { return 'warm' } })
  const pickVoice = (v) => { setAiVoice(v); try { localStorage.setItem('zm-video-ai-voice', v) } catch { /* ignore */ } }
  // ZaMarket's own videos (recruiting sellers and affiliates, shoppers) sound
  // energetic by default; a tone picked for them is remembered for them only.
  const toneKey = kind === 'market' ? 'zm-video-ai-tone-market' : 'zm-video-ai-tone'
  useEffect(() => { try { setAiTone(localStorage.getItem(toneKey) || (kind === 'market' ? 'energetic' : 'warm')) } catch { /* ignore */ } }, [toneKey, kind])
  const pickTone = (v) => { setAiTone(v); try { localStorage.setItem(toneKey, v) } catch { /* ignore */ } }
  const [hearing, setHearing] = useState(null)
  const chooseShort = (v) => { setShort(v); try { localStorage.setItem('zm-video-ad', v ? '1' : '0') } catch { /* ignore */ } }
  useEffect(() => { let m = null; try { m = localStorage.getItem(`zm-video-motion2-${kind}`) } catch { /* ignore */ } setMotionState(m || defaultMotion(kind)) }, [kind])
  setMotion(motion)
  const chooseMotion = (m) => { setMotionState(m); try { localStorage.setItem(`zm-video-motion2-${kind}`, m) } catch { /* ignore */ } }
  const [scenes, setScenes] = useState([])
  const [open, setOpen] = useState(null)
  const [choosing, setChoosing] = useState(null)
  const cache = useRef(new Map())
  const [loaded, setLoaded] = useState(0)
  const [end, setEnd] = useState(null)

  // AI photo check (cars): which photo really shows each feature, before the
  // video is made. Runs by itself for a car with no changes of yours yet.
  const [ai, setAi] = useState({ state: 'idle' })
  const touched = useRef(false)
  // Cars and products: photo check. Lunch plans: the AI writes the whole
  // video as an offer, from the plan's own facts and photos.
  const aiKind = kind === 'vehicle' || kind === 'product' || kind === 'lunch'
  const [aiCaption, setAiCaption] = useState('')
  const lunchKey = pick && kind === 'lunch' ? `zm-lunch-ai-v4-${pick.id}-${showSeller ? 'named' : 'za'}-${JSON.stringify([pick.title, pick.dishes, pick.cover_url, pick.in_the_box, pick.group_discounts, pick.day_discounts, pick.trial_first, pick.guarantee, pick.cutoff_hour, pick.delivery_windows]).length}` : ''
  const applyLunch = (r) => {
    const written = (r.scenes || []).map((x) => sceneFrom({ scene: { kicker: x.kicker, line: x.line, sub: x.sub, say: x.say } }, x.photo_url || null))
    // The pain-point opening, what it is and who cooks it; then the AI's
    // scenes about the food; the week menu and the offer card; the AI's
    // "nothing to lose" scene; "how to order" closes it.
    const fixed = parts.starter.filter((x) => x.fixed)
    const slot = (n) => fixed.filter((x) => (x.slot || (x.type === 'offer' ? 'after' : 'close')) === n)
    const food = Math.min(written.length, 1)
    const list = [...slot('open'), ...slot('story'), ...written.slice(0, food), ...slot('after'), ...written.slice(food), ...slot('close')].map((x) => ({ ...x, id: x.id || sceneFrom({ scene: {} }).id }))
    setScenes(list); setOpen(null)
    setAiCaption(r.caption ? `${r.caption}\n${link}` : '')
    setAi({ state: 'done', lunch: true, count: list.length })
  }
  // What you tell the AI to include or change ("mention the Friday fish",
  // "start with the price", "shorter"). Sent with the next "Write again".
  const [guide, setGuide] = useState('')
  const runLunch = async (fresh) => {
    let cached = null
    if (!fresh) { try { cached = JSON.parse(localStorage.getItem(lunchKey) || 'null') } catch { cached = null } }
    if (cached?.scenes?.length) return applyLunch(cached)
    setAi({ state: 'writing' })
    try {
      const r = await askAssist({ task: 'lunch_video', deal_id: pick.id, hide_seller: !showSeller, ...(guide.trim() ? { guide: guide.trim() } : {}), ...(fresh ? { again: true } : {}) })
      try { localStorage.setItem(lunchKey, JSON.stringify(r)) } catch { /* full */ }
      if (touched.current) { setAi({ state: 'done', lunch: true, count: (r.scenes || []).length, late: true }); return }
      applyLunch(r)
    } catch (e) { setAi({ state: 'error', note: e.message }) }
  }
  const featureList = useMemo(() => (parts && aiKind ? (roomy ? rankFeatures(vehicleOf(pick).features).map((f) => f.label).slice(0, 20) : parts.blocks.filter((b) => b.feature).map((b) => b.label).slice(0, 12)) : []), [parts, aiKind, roomy, pick])
  // Features the AI saw that you left out (it saw them; you decide).
  const [leftOut, setLeftOut] = useState(() => new Set())
  const summarise = (m) => {
    const asked = m.features || []
    const found = asked.filter((f) => f.photo >= 0)
    const unseen = asked.filter((f) => f.photo < 0 && parts.starter.some((s) => s.feature && s.line === f.feature)).map((f) => f.feature)
    return { state: 'done', match: m, found: found.length, total: asked.length, unseen, maybe: found.filter((f) => f.sure === 'maybe').length, spotted: m.spotted || [] }
  }
  // Spotted features the AI was sure of are in unless you take them out;
  // "maybe" ones are out unless you put them in.
  const kept = (m, off) => (m.spotted || []).filter((f) => (f.sure === 'yes' ? !off.has(f.feature) : off.has(`+${f.feature}`)))
  const build = (m, off) => roomTour ? showroomScenes(m, pick.images || [], { extra: kept(m, off), item: pick, tour: true }) : roomy ? carLines(showroomScenes(m, pick.images || [], { extra: kept(m, off), item: pick })) : touring ? tourScenes(parts.starter[0], m, pick.images || [], { extra: kept(m, off), specs: parts.starter.find((x) => x.type === 'specs'), item: pick }) : carLines(applyPhotoMatch(parts.starter, m, pick.images || [], { extra: kept(m, off), keepUnseen: kind !== 'vehicle' }))
  // A car video's spoken lines, written by the AI with excitement, one per
  // photo scene, naming exactly what that photo shows (kept for this car on
  // this phone). Until they arrive, the video's own lines are used.
  const carLines = (list) => {
    if (kind !== 'vehicle' || !Array.isArray(list)) return list
    const want = list.filter((x) => x.feature && (Array.isArray(x.feats) || x.caption))
    if (!want.length) return list
    const key = `zm-car-lines-${roomy ? 'room-' : ''}${pick.id}-${want.map((x) => (x.feats || [x.line]).join('+')).join('|').length}`
    const withLines = (lines) => (l) => l.map((x) => { const k = want.findIndex((w) => w.id === x.id); return k >= 0 && lines[k] ? { ...x, say: lines[k] } : x })
    let had = null
    try { had = JSON.parse(localStorage.getItem(key) || 'null') } catch { had = null }
    if (Array.isArray(had) && had.length === want.length) return withLines(had)(list)
    const v = vehicleOf(pick)
    askAssist({ task: 'car_lines', product_id: pick.id, car: { make: v.make, model: v.model, year: v.year }, scenes: want.map((x) => ({ features: x.feats || [], caption: x.caption ? x.line : '' })) })
      .then((r) => {
        const lines = Array.isArray(r?.lines) ? r.lines : []
        if (!lines.some(Boolean)) return
        try { localStorage.setItem(key, JSON.stringify(lines)) } catch { /* full */ }
        if (!touched.current) setScenes((cur) => withLines(lines)(cur))
      }, () => {})
    return list
  }
  // "Explain it": the listing's own words straight away, then the AI's
  // lesson (what it is, who it's for, how to use it, what to check).
  const explainKey = pick ? `zm-${pitching ? 'pitch' : 'explain'}-v4-${kind}-${pick.id}${showSeller ? '-n' : ''}` : ''
  const applyExplain = (r) => {
    const list = (pitching && pitchScenes(subject, kind, r)) || explainScenes(subject, kind, r)
    setScenes(list); setOpen(null)
    setAiCaption(r.caption ? `${r.caption}\n${link}\n#ZaMarket #Lusaka #Zambia` : '')
    setAi({ state: 'done', explain: true, pitch: pitching, count: list.length })
  }
  const runExplain = async (fresh) => {
    let cached = null
    if (!fresh) { try { cached = JSON.parse(localStorage.getItem(explainKey) || 'null') } catch { cached = null } }
    if (cached?.scenes?.length) return applyExplain(cached)
    setAi({ state: 'writing', explain: true, pitch: pitching })
    try {
      // For a car advert, first look up what this model is known for (kept
      // for this car on this phone), then write the advert with those facts.
      let research = []
      if (pitching && kind === 'vehicle') {
        const rk = `zm-car-facts-${pick.id}`
        try { research = JSON.parse(localStorage.getItem(rk) || '[]') } catch { research = [] }
        if (!research.length) {
          setAi({ state: 'writing', explain: true, pitch: true, note: 'Looking up what this model is known for…' })
          try { research = (await askAssist({ task: 'car_research', product_id: pick.id }))?.facts || [] } catch { research = [] }
          try { if (research.length) localStorage.setItem(rk, JSON.stringify(research)) } catch { /* full */ }
          setAi({ state: 'writing', explain: true, pitch: true })
        }
      }
      const r = await askAssist({ task: 'explain', product_id: pick.id, mode: pitching ? 'pitch' : 'explain', ...(research.length ? { research } : {}), ...(guide.trim() ? { guide: guide.trim() } : {}), ...(fresh ? { again: true } : {}) })
      if (!r.scenes?.length) { setAi({ state: 'error', explain: true, note: 'the AI did not write anything safe to use; the video uses the listing’s own words' }); return }
      try { localStorage.setItem(explainKey, JSON.stringify(r)) } catch { /* full */ }
      if (touched.current) { setAi({ state: 'done', explain: true, count: r.scenes.length, late: true }); return }
      applyExplain(r)
    } catch (e) { setAi({ state: 'error', explain: true, note: e.message }) }
  }
  const runAi = async (fresh) => {
    if (kind === 'lunch' && pick) return runLunch(fresh)
    if ((explaining || pitching) && pick) return runExplain(fresh)
    if (!pick || !aiKind || !(pick.images || []).length) return
    const off = new Set(); setLeftOut(off)
    const cached = !fresh && cachedMatch(pick, featureList)
    if (cached) { setScenes(build(cached, off)); setAi(summarise(cached)); return }
    setAi({ state: 'checking', step: 0, steps: Math.ceil(Math.min((pick.images || []).length, 64) / 16) })
    try {
      const m = await matchPhotos(pick, featureList, (step, steps) => setAi({ state: 'checking', step, steps }))
      if (touched.current) { setAi({ ...summarise(m), late: true }); return }
      setScenes(build(m, off)); setOpen(null)
      setAi(summarise(m))
    } catch (e) { setAi({ state: 'error', note: e.message }) }
  }
  const toggleSeen = (f) => {
    if (!ai.match) return
    if (touched.current && !window.confirm('Rebuild the video with this change? Your own changes to the scenes are replaced.')) return
    const key = f.sure === 'yes' ? f.feature : `+${f.feature}`
    const off = new Set(leftOut); if (off.has(key)) off.delete(key); else off.add(key)
    touched.current = false; forget()
    setLeftOut(off); setScenes(build(ai.match, off)); setOpen(null)
  }
  const isKept = (f) => (f.sure === 'yes' ? !leftOut.has(f.feature) : leftOut.has(`+${f.feature}`))
  const aiAgain = () => {
    if (touched.current && !window.confirm(kind === 'lunch' || explaining || pitching ? 'Let the AI write the video again? Your changes are replaced.' : 'Let the AI arrange the photos again? Your changes for this car are replaced.')) return
    touched.current = false; forget()
    runAi(true)
  }

  // Your arrangement is kept on this device for each listing.
  useEffect(() => {
    if (!parts) return
    let saved = null
    try { saved = JSON.parse(localStorage.getItem(draftKey) || 'null') } catch { saved = null }
    const hasDraft = Array.isArray(saved) && saved.length
    setScenes(hasDraft ? saved : explaining ? explainScenes(subject, kind) : roomy ? showroomScenes(null, pick.images || [], { item: pick, tour: roomTour }) : touring ? tourScenes(parts.starter[0], null, pick.images || [], { specs: parts.starter.find((x) => x.type === 'specs'), item: pick }) : parts.starter)
    touched.current = !!hasDraft
    setAi({ state: 'idle' }); setAiCaption('')
    if (!hasDraft && aiKind) runAi(false)
    setOpen(null); setEditing(false)
    endCard(roomy ? { ...parts, end: { ...parts.end, cta: 'Ask about this car' } } : parts, link).then(setEnd)
    loadPhotos(parts.photos, cache.current).then(() => setLoaded((n) => n + 1))
  }, [parts, explaining, pitching, touring, roomy, roomTour])
  // Kept only once you have changed something: an untouched video is simply
  // rebuilt (and photo-checked) next time.
  useEffect(() => { if (draftKey && scenes.length && touched.current) { try { localStorage.setItem(draftKey, JSON.stringify(scenes)) } catch { /* full */ } } }, [scenes, draftKey])
  const forget = () => { try { localStorage.removeItem(draftKey) } catch { /* ignore */ } }
  useEffect(() => {
    const missing = scenes.flatMap((x) => [x.photo, ...(x.photos || [])]).filter((u) => u && !cache.current.has(u))
    if (missing.length) loadPhotos(missing, cache.current).then(() => setLoaded((n) => n + 1))
  }, [scenes])

  const cut = useMemo(() => (short ? adCut(scenes, secs) : scenes), [short, scenes, secs])
  const inCut = useMemo(() => new Set(cut.map((x) => x.id)), [cut])
  // The closing words follow what the video already said (not one line for all).
  const endSay = useMemo(() => (!parts ? '' : kind === 'market' ? parts.endSay : closingLine(kind, cut, { freeDelivery: settings?.delivery_included === true || settings?.delivery_included === 'true' })), [parts, kind, cut, settings?.delivery_included])
  const lastWords = useMemo(() => (!parts || !roomy ? parts?.end : { ...parts.end, cta: 'Ask about this car', room: true, foot: cut.find((x) => x.note)?.note || 'Virtual showroom.' }), [parts, roomy, cut])
  const script = useMemo(() => (parts ? { slides: cut, end: lastWords, endSay, caption: aiCaption || parts.caption, voice: voiceFor(cut, endSay) } : null), [parts, cut, lastWords, aiCaption, endSay])
  const assets = useMemo(() => (end && script ? { imgs: script.slides.map((x) => sceneImages(x, (u) => cache.current.get(u))), end } : null), [script, end, loaded])

  // The showroom: the car is lifted out of its photos on this device, once.
  // Until it is ready the preview shows the plain photos.
  const [roomStage, setRoomStage] = useState('')
  useEffect(() => {
    if (!roomy || !assets || !script || script.slides[0]?.type !== 'room' || assets.imgs.every((x) => !x)) { setRoomStage(''); return undefined }
    let on = true
    readyShowroom(script.slides, assets.imgs, (x) => on && setRoomStage(x)).then(() => on && setRoomStage(''), (e) => on && setRoomStage(e.message))
    return () => { on = false }
  }, [roomy, assets, script])
  const lacking = roomy && ai.match ? showroomFit(ai.match).map((k) => ({ exterior_front: 'front', exterior_side: 'side', exterior_rear: 'back' })[k]) : []

  // Editing scenes
  const update = (id, patch) => { touched.current = true; setScenes((list) => list.map((x) => (x.id === id ? { ...x, ...patch } : x))) }
  const move = (i, d) => setScenes((list) => {
    touched.current = true; const n = [...list]; const j = i + d; if (j < 0 || j >= n.length) return list; [n[i], n[j]] = [n[j], n[i]]; return n })
  const remove = (id) => { touched.current = true; setScenes((list) => list.filter((x) => x.id !== id)); setOpen(null) }
  const add = (block) => {
    touched.current = true
    const at = open ? scenes.findIndex((x) => x.id === open) + 1 : scenes.length
    const sc = sceneFrom(block, block.photo || (block.scene.type === 'specs' ? scenes[Math.max(0, at - 1)]?.photo : null))
    setScenes((list) => [...list.slice(0, at), sc, ...list.slice(at)])
    setOpen(sc.id)
    // A feature needs the photo that shows it: ask for it straight away.
    if (!sc.photo && block.scene.type !== 'specs') setChoosing({ id: sc.id, hint: block.feature ? `Choose the photo that shows “${block.label}”` : 'Choose a photo for this scene' })
  }
  const restart = () => {
    if (!window.confirm('Go back to the automatic video? Your changes for this listing are replaced.')) return
    touched.current = false; forget(); setScenes(parts.starter); setOpen(null)
    if (aiKind) runAi(false)
  }

  // A looping preview while nothing is recording. With a scene open, only
  // that scene plays, so you can see exactly what it looks like.
  // "Play with sound" restarts the preview from the top with every sound effect.
  const [replay, setReplay] = useState(0)
  const stopFx = useRef(null)
  useEffect(() => () => stopFx.current?.(), [])
  useEffect(() => {
    if (!assets || !script || busy || !script.slides.length) return
    setPace(secs); setMotion(motion)
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const focus = open ? script.slides.findIndex((x) => x.id === open) : -1
    const len = videoLength(script.slides)
    const start = performance.now()
    let id
    const step = () => {
      const el = (performance.now() - start) / 1000
      const t = focus >= 0 ? focus * pace() + (el % pace()) : el % len
      drawFrame(ctx, t, script.slides, assets.imgs, assets.end); id = requestAnimationFrame(step)
    }
    id = requestAnimationFrame(step)
    playing.current = id
    return () => cancelAnimationFrame(id)
  }, [assets, script, busy, secs, open, motion, replay])

  const spec = () => ({
    title: title(pick), slug: pick.slug || pick.id, kind, link, pace: secs, motion, studio, ticks,
    script: { slides: script.slides, end: script.end, endSay, caption: script.caption },
    ...(music ? { music: { blob: music.blob, start: sound.start || 0, name: music.name } } : {}),
  })

  // Silent: hand the video to My videos and carry on. It is built in the
  // background; you can leave this page.
  const make = async (voice) => {
    if (!assets || !script.slides.length) return
    if (fast()) {
      if (voice) return recordVoice()
      await begin(spec())
      toast('Making your video. You can leave this page; it will be in My videos.')
      return
    }
    // Older phones: record in real time, as before.
    setOpen(null); setMotion(motion)
    setBusy(voice ? 'voice' : 'silent'); setProgress(0); setScene(0)
    ctrl.current = voice ? voiceController(script.slides.length, setScene) : null
    try {
      const countdown = voice ? countIn : null
      const r = await recordVideo(canvas.current, script, assets, { voice, onProgress: setProgress, onStage: setStage, controller: ctrl.current, countdown })
      await keepVideo({ title: title(pick), slug: pick.slug || pick.id, kind, caption: script.caption, blob: r.blob })
      toast('Video ready')
    } catch (e) {
      toast(/Permission|NotAllowed/i.test(e.name || e.message) ? 'Allow the microphone to record your voice.' : e.message, true)
    }
    setBusy(''); setStage(''); setCount(0); ctrl.current = null
  }

  const countIn = async () => {
    setStage('Get ready')
    for (const n of [3, 2, 1]) { setCount(n); tick(false); await sleep(1000) }
    setCount(0); tick(true)
  }

  // With your voice: only your voice is recorded live, with the moments you
  // tap Next. The video is then built around it, quickly, in My videos.
  const recordVoice = async () => {
    setOpen(null); setBusy('voice'); setScene(0); setStage('Getting ready…')
    const marks = [{ i: 0, at: 0 }]
    let t0 = 0
    const c = voiceController(script.slides.length, (i) => { setScene(i); marks.push({ i, at: (c.at - t0) / 1000 }) })
    ctrl.current = c
    let mic = null; let raf = 0
    try {
      mic = await openMic()
      setPace(secs); setMotion(motion)
      const ctx = canvas.current.getContext('2d')
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      drawFrame(ctx, 0.6, script.slides, assets.imgs, assets.end)
      await countIn()
      const type = pickAudio()
      const rec = new MediaRecorder(mic, type ? { mimeType: type, audioBitsPerSecond: 128000 } : undefined)
      const chunks = []
      rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data) }
      const stopped = new Promise((ok) => { rec.onstop = ok })
      await new Promise((ok) => { rec.onstart = ok; rec.start(500) })
      t0 = performance.now(); c.at = t0
      setStage('Recording')
      const done = new Promise((ok) => { const f = c.finish; c.finish = () => { f(); ok() } })
      const draw = () => {
        drawFrame(ctx, heldTime(c.i, (performance.now() - c.at) / 1000, script.slides), script.slides, assets.imgs, assets.end)
        raf = requestAnimationFrame(draw)
      }
      raf = requestAnimationFrame(draw)
      await done
      const duration = (performance.now() - t0) / 1000
      cancelAnimationFrame(raf)
      rec.stop(); await stopped
      const audio = new Blob(chunks, { type: (rec.mimeType || type || 'audio/webm').split(';')[0] })
      await begin({ ...spec(), audio, marks, duration })
      toast('Recorded. Your video is being made; you can leave this page.')
    } catch (e) {
      toast(/Permission|NotAllowed/i.test(e.name || e.message) ? 'Allow the microphone to record your voice.' : e.message, true)
    } finally {
      cancelAnimationFrame(raf)
      mic?.getTracks().forEach((t) => t.stop())
      setBusy(''); setStage(''); setCount(0); ctrl.current = null
    }
  }
  // The AI reads the script; the video is built around its voice.
  const aiLines = (s) => ({ slides: s.slides, endSay: s.endSay })
  const makeAi = async () => {
    if (!fast()) return toast('This phone records videos the slow way, which cannot carry an AI voice. Use Chrome, or a newer phone.', true)
    setOpen(null); setBusy('ai'); setStage('The AI voice is reading the script…')
    try {
      const v = await aiVoiceOver(aiLines(script), aiVoice, aiTone)
      await begin({ ...spec(), studio: false, audio: v.audio, marks: v.marks, duration: v.duration })
      toast(v.unsure.length ? `Your video is being made. Listen to scene ${v.unsure.map((i) => i + 1).join(', ')}: the voice may not have read it word for word.` : 'Your video is being made with the AI voice; you can leave this page.')
    } catch (e) { toast(e.message, true) } finally { setBusy(''); setStage('') }
  }
  // Your own recording of the whole script, made in one go (here or in any
  // recorder app): each scene is placed where you start reading its line.
  const [reading, setReading] = useState(false)
  const [talking, setTalking] = useState(false)
  // Talk freely: the photos the AI editor may use, and the video built from
  // your recording and its plan.
  const talkPhotos = useMemo(() => {
    if (!script) return []
    const all = [...(pick?.images || []), ...script.slides.flatMap((x) => [x.photo, ...(x.photos || [])])].filter((u) => typeof u === 'string' && /^https:\/\//.test(u))
    return [...new Set(all)].slice(0, 16)
  }, [script, pick])
  const makeTalk = async ({ file, words, moments, captions }) => {
    if (!fast()) { toast('This phone records videos the slow way, which cannot use a separate recording. Use Chrome, or a newer phone.', true); return false }
    setBusy('take'); setStage('Cutting the video to your voice…')
    try {
      const v = await shapeTalk(file, words[0].s, words[words.length - 1].e)
      const plan = planSlides(moments, script.slides, talkPhotos, { captions, shift: v.shift })
      if (!plan.slides.length) throw new Error('Nothing to show. Try again.')
      const endAt = plan.endAt ?? Math.max(0.5, v.speechEnd + 0.1)
      const base = spec()
      await begin({ ...base, script: { ...base.script, slides: plan.slides }, audio: v.audio, marks: [...plan.marks, { i: plan.slides.length, at: endAt }], duration: v.length, captions: captions ? captionBites(words, v.shift) : null, captionsUntil: endAt })
      toast('Your video is being made, cut to your voice. You can leave this page; it will be in My videos.')
      return true
    } catch (e) { toast(/decode|Unable to/i.test(e.message) ? 'That file could not be read. Use an audio or video recording.' : e.message, true); return false } finally { setBusy(''); setStage('') }
  }
  const [slides, setSlides] = useState(false)
  const useTake = async (file) => {
    if (!fast()) return toast('This phone records videos the slow way, which cannot use a separate recording. Use Chrome, or a newer phone.', true)
    setBusy('take'); setStage('Placing your voice…')
    try {
      const lines = [...script.slides.map((x) => x.say || ''), endSay || '']
      const v = await placeVoice(file, lines)
      await begin({ ...spec(), audio: v.audio, marks: v.marks, duration: v.duration })
      setReading(false)
      toast(v.confident ? 'Your voice is in place. The video is being made; you can leave this page.' : `The video is being made, but only ${v.found} of ${v.needed} pauses between lines were clear. Watch it; next time take a breath between lines.`, !v.confident)
    } catch (e) { toast(/decode|Unable to/i.test(e.message) ? 'That file could not be read. Use an audio or video recording.' : e.message, true) } finally { setBusy(''); setStage('') }
  }
  const hearAi = async () => {
    if (hearing?.url) { hearing.el?.pause(); URL.revokeObjectURL(hearing.url); setHearing(null); return }
    setHearing({ loading: true })
    try {
      const v = await aiVoiceOver(aiLines(script), aiVoice, aiTone)
      const url = URL.createObjectURL(v.audio); const el = new Audio(url)
      el.onended = () => { URL.revokeObjectURL(url); setHearing(null) }
      setHearing({ url, el }); await el.play()
    } catch (e) { setHearing(null); toast(e.message, true) }
  }
  useEffect(() => {
    if (stage !== 'Recording') return
    const at = performance.now(); setElapsed(0)
    const id = setInterval(() => setElapsed((performance.now() - at) / 1000), 500)
    return () => clearInterval(id)
  }, [stage])
  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); toast(`${what} copied`) } catch { toast('Copy did not work here', true) } }
  const title = (p) => (kind === 'market' ? p.name : kind === 'vehicle' ? vehicleTitle(vehicleOf(p), p.name) : p.name)

  return (
    <div className="vx vx-form vx-video">
      <div className="vx-form-head">
        <div><h1>Video maker</h1>{affiliate && <p><b>Videos to promote live listings,</b> with the ZaMarket brand and <b>your own link</b>, so every sale from the video is credited to you. Read the script in your own voice, or ask us for the AI voice.</p>}<p>Turn a car, a product or a lunch plan into a short vertical video for TikTok, Reels, Facebook and WhatsApp status, made from its own photos and details. No face or camera needed.</p></div>
      </div>
      {!pick && <MyVideos team={!affiliate} videos={videos} toast={toast} copy={copy} kit={{ sounds, setSounds, sound, setSound, music, fetching }} />}
      {!affiliate && !pick && <VideoRequests onOpen={(r) => { const k = r.deal_id ? 'lunch' : 'product'; setAsFor(r.reseller?.code ? { code: r.reseller.code, name: r.reseller.full_name || 'the affiliate' } : null); planned.current = { kind: k, id: r.deal_id || r.product_id }; if (kind === k && items) setItems([...items]); else setKind(k) }} />}
      {!affiliate && asFor && <p className="vx-ai-note">Making this for <b>{asFor.name}</b>: the link in the video and caption carries their code, so the sale is theirs. <button type="button" className="vx-btn outline" onClick={() => setAsFor(null)}>Use my own link</button></p>}
      {/* Make whatever you want, whenever you want. Today's plan is only a
          suggestion, marked on its card. */}
      <section className="vx-choose">
        <h2>What do you want to make?</h2>
        <div className="vx-choose-grid">
          {CHOICES.filter((c) => !affiliate || c.kind !== 'market').map((c) => {
            const on = kind === c.kind && (!c.style || style === c.style)
            const sug = today.kind === c.kind && (today.style || '') === (c.style || '') && !!today.short === !!c.short
            return (
              <button key={c.key} type="button" disabled={!!busy} className={`${on ? 'on' : ''}${sug ? ' sug' : ''}`} onClick={() => { if (c.style) chooseStyle(c.style); setPick(null); setKind(c.kind) }}>
                <b>{c.label}</b><small>{c.note}</small>{sug && <em>Suggested today</em>}
              </button>
            )
          })}
        </div>
        {!affiliate && <div className="vx-today-go">
          <small>Not sure? Today’s suggestion: <b>{today.label}</b> · {today.why}.</small>
          <button type="button" className="vx-btn ghost" disabled={!!busy} onClick={() => makeToday(false)}>Pick it for me</button>
          {pick && kind === today.kind && <button type="button" className="vx-btn ghost" disabled={!!busy} onClick={() => makeToday(true)}>Another</button>}
        </div>}
      </section>

      {!pick ? (
        items === null ? <Loading /> : !items.length ? <p className="vx-muted">Nothing live here yet.</p> : (
          <div className="vx-video-pick">
            {items.map((p) => (
              <button key={p.id} type="button" onClick={() => setPick(p)} className={p.id === suggestedId ? 'sug' : ''}>
                {p.id === suggestedId && <em className="vx-video-sug">Not made in a while</em>}
                {kind === 'market' && <span className="vx-video-topic">ZaMarket</span>}
                {p.images?.[0] || p.cover_url ? <img src={p.images?.[0] || p.cover_url} alt="" loading="lazy" /> : <span />}
                <strong>{title(p)}</strong>
                <small>{kind === 'market' ? p.desc : kind === 'lunch' ? (p.from ? `From ${money(p.from, { whole: true })}` : '') : money(p.price, { whole: true })}</small>
              </button>
            ))}
          </div>
        )
      ) : (
        <div className={`vx-video-work${busy === 'voice' && (stage === 'Get ready' || stage === 'Recording') ? ' studio' : ''}`}>
          <div className="vx-video-stage">
            <canvas ref={canvas} width={W} height={H} />
            {!assets && <div className="vx-video-wait"><Loading /></div>}
            {open && !busy && <div className="vx-video-focus">Showing scene {scenes.findIndex((x) => x.id === open) + 1}</div>}
            {busy && !count && <div className={`vx-video-rec${stage === 'Recording' ? ' live' : ''}`}><span>{stage === 'Recording' ? (busy === 'voice' ? `● REC ${clock(elapsed)}` : `● Recording ${Math.round(progress * 100)}%`) : stage || 'Getting ready…'}</span></div>}
            {count > 0 && <div className="vx-countdown" aria-live="assertive"><b key={count}>{count}</b><small>Recording starts…</small></div>}
          </div>
          {busy === 'voice' && (stage === 'Recording' || stage === 'Get ready') && ctrl.current && (
            <div className="vx-prompter">
              <div className="vx-prompter-top">
                <small>{stage === 'Get ready' ? 'Get ready. Your first line:' : scene < script.slides.length ? `Scene ${scene + 1} of ${script.slides.length + 1}` : 'Last scene'}</small>
                <small>It waits for you. Read at your own pace.</small>
              </div>
              <p className="vx-prompter-now">{scene < script.slides.length ? (script.slides[scene].say || 'No words for this scene. Say something about it, or tap Next.') : script.endSay}</p>
              {scene + 1 < script.slides.length && script.slides[scene + 1].say && <p className="vx-prompter-next"><span>Next</span>{script.slides[scene + 1].say}</p>}
              {scene + 1 === script.slides.length && <p className="vx-prompter-next"><span>Next</span>{script.endSay}</p>}
              <div className="vx-prompter-buttons">
                <button type="button" className="vx-btn ghost" disabled={scene === 0 || stage !== 'Recording'} onClick={() => ctrl.current?.back()}>Back</button>
                {scene < script.slides.length
                  ? <button type="button" className="vx-btn primary big" disabled={stage !== 'Recording'} onClick={() => ctrl.current?.next()}>Next scene →</button>
                  : <button type="button" className="vx-btn primary big" onClick={() => ctrl.current?.finish()}>Finish recording</button>}
              </div>
              {scene < script.slides.length && stage === 'Recording' && <button type="button" className="vx-btn ghost vx-prompter-end" onClick={() => ctrl.current?.finish()}>Finish now</button>}
            </div>
          )}
          <div className="vx-video-side">
            <button type="button" className="vx-btn ghost" onClick={() => setPick(null)} disabled={!!busy}>← Choose another</button>
            <h2>{title(pick)}</h2>
            <p className="vx-muted tiny">About {Math.round(videoLength(script.slides || []))} seconds · {script.slides.length} scenes · MP4{fast() ? ' · made in seconds, you can leave the page' : ''}</p>
            {aiKind && <AiCheck ai={ai} again={aiAgain} toggle={toggleSeen} isKept={isKept} car={kind === 'vehicle'} guide={guide} setGuide={setGuide} />}
            <div className="vx-video-buttons">
              <button type="button" className="vx-btn primary big" disabled={!assets || !!busy} onClick={() => make(false)}>{busy === 'silent' ? 'Recording…' : 'Make video'}</button>
              {!affiliate && <button type="button" className="vx-btn outline vx-talk-btn" disabled={!assets || !!busy} onClick={() => { setTalking((x) => !x); setReading(false) }}>{busy === 'take' && talking ? 'Cutting to your voice…' : 'Talk freely: the video follows you'}</button>}
              {!affiliate && <button type="button" className="vx-btn outline" disabled={!assets || !!busy} onClick={() => { setReading((x) => !x); setTalking(false) }}>{busy === 'take' && reading ? 'Placing your voice…' : 'Read the script and record'}</button>}
              <button type="button" className="vx-btn outline" disabled={!assets || !!busy} onClick={() => make(true)}>{busy === 'voice' ? 'Recording your voice…' : affiliate ? 'Record your voice while the scenes play' : 'Record while the scenes play'}</button>
              {!affiliate && <button type="button" className="vx-btn outline" disabled={!assets || !!busy} onClick={makeAi}>{busy === 'ai' ? 'The AI is reading…' : 'Make it with an AI voice'}</button>}
              <button type="button" className="vx-btn outline" disabled={!assets || !!busy} onClick={() => setSlides(true)}>Make photo slides</button>
            </div>
            {slides && assets && <PhotoSlides script={script} assets={assets} slug={pick?.slug || 'zamarket'} caption={script.caption} copy={copy} close={() => setSlides(false)} />}
            {talking && <TalkFreely key={pick?.id} pick={pick} title={title(pick)} kind={kind} script={script} photos={talkPhotos} busy={!!busy} onMake={makeTalk} toast={toast} close={() => setTalking(false)} />}
            {reading && <ReadScript script={script} endSay={endSay} kind={kind} busy={!!busy} onUse={useTake} hearAi={hearAi} hearing={hearing} toast={toast} close={() => setReading(false)} />}
            {affiliate && <AskAiVoice kind={kind} pick={pick} toast={toast} />}
            {!affiliate && <section className="vx-card-block vx-aivoice">
              <h3>AI voice</h3>
              <div className="vx-tabs">{AI_VOICES.map(([v, l]) => <button key={v} type="button" disabled={!!busy} className={aiVoice === v ? 'on' : ''} onClick={() => pickVoice(v)}>{l}</button>)}</div>
              <div className="vx-tabs">{AI_TONES.map(([v, l]) => <button key={v} type="button" disabled={!!busy} className={aiTone === v ? 'on' : ''} onClick={() => pickTone(v)}>{l}</button>)}</div>
              <button type="button" className="vx-btn ghost" disabled={!!busy || hearing?.loading} onClick={hearAi}>{hearing?.loading ? 'Reading the script…' : hearing?.url ? '■ Stop' : '▶ Hear the whole voice-over'}</button>
              <small className="vx-muted">The AI reads the “Voice-over script” below, word for word, and each scene shows while its line is read. Change a scene’s words to change what it says. Hearing it first does not read it twice: the video uses the same recording.</small>
            </section>}
            <MyVideos team={!affiliate} videos={videos} toast={toast} copy={copy} kit={{ sounds, setSounds, sound, setSound, music, fetching }} />
            {!editing ? (
              <section className="vx-card-block vx-change">
                <h3>Something not right?</h3>
                <p className="vx-muted tiny">The video is made for you from the listing. If a photo, the words or the specifications should be different, change just that scene.</p>
                <button type="button" className="vx-btn outline" disabled={!!busy} onClick={() => setEditing(true)}>Change scenes ({scenes.length})</button>
              </section>
            ) : (
              <SceneEditor parts={parts} scenes={scenes} left={short ? scenes.filter((x) => !inCut.has(x.id)).map((x) => x.id) : []} open={open} setOpen={setOpen} update={update} move={move} remove={remove} add={add}
                restart={restart} choosing={choosing} setChoosing={setChoosing} busy={!!busy} close={() => { setEditing(false); setOpen(null) }} />
            )}
            {!roomy && (<div className="vx-pace">
              <span>Photos</span>
              <div className="vx-tabs">{MOTIONS.map(([m, l]) => <button key={m} type="button" disabled={!!busy} className={motion === m ? 'on' : ''} onClick={() => chooseMotion(m)}>{l}</button>)}</div>
            </div>)}
            {sellerName && (
              <div className="vx-pace">
                <span>Seller’s name</span>
                <div className="vx-tabs">{[[false, 'Only ZaMarket'], [true, `Show ${sellerName.length > 22 ? `${sellerName.slice(0, 20)}…` : sellerName}`]].map(([v, l]) => <button key={String(v)} type="button" disabled={!!busy} className={showSeller === v ? 'on' : ''} onClick={() => nameSeller(v)}>{l}</button>)}</div>
                <small className="vx-muted">{showSeller ? `The video names ${sellerName}${kind === 'lunch' ? ', introduces the cook by name and says something warm about them, built from the plan’s “Who cooks” box' : ''}. Remembered for this seller.` : `The video shows only ZaMarket; the seller is not named in the words, the voice or the caption. Remembered for this seller.`}</small>
              </div>
            )}
            {!affiliate && kind === 'lunch' && pick && showSeller && (
              <CookPicture deal={pick} url={cookPhoto} busy={!!busy} onSaved={(map) => setCookPics(map)} current={cookPics || settings?.video_cook_pictures || {}} />
            )}
            {(kind === 'product' || kind === 'vehicle') && (
              <div className="vx-pace">
                <span>Kind of video</span>
                <div className="vx-tabs">{[['pitch', 'Sell it (AI)'], ['ad', kind === 'vehicle' ? 'Features explained' : 'Listing words'], ...(kind === 'vehicle' ? [['room', 'Showroom'], ['roomtour', 'Showroom tour'], ['tour', 'Photo tour']] : []), ['explain', 'Explain it']].map(([v, l]) => <button key={v} type="button" disabled={!!busy} className={shownStyle === v ? 'on' : ''} onClick={() => chooseStyle(v)}>{l}</button>)}</div>
                {roomy && roomStage && <p className="vx-ai-note" role="status">{roomStage}</p>}
                {lacking.length > 0 && <p className="vx-ai-note">No photo of the {lacking.join(' or the ')} was found for this car. The showroom works best with the front, the side and the back; without them, choose Photo tour.</p>}
                <small className="vx-muted">{roomTour ? 'You walk round the car in the showroom, get in and look around: in every photo the view turns, then goes up to each feature as it is named. Then what else it has, the price and the link. Tap “Make it with an AI voice” to have the features read out.' : roomy ? 'A visit to a showroom: the car waits in the dark, the lights come on, you walk round it, get in, and come out at the back. Then the price and the link. The room is drawn and the last screen says so; the car is always the real photos, with other dealers’ yellow plates covered.' : touring ? 'Shows the car: every photo, whole and uncropped, walking round it (front, side, back, wheels, then inside), with a short label of what to notice. No explaining, just showing. Then the price.' : pitching ? 'The AI writes a persuasive advert from the real facts: the hook, what each feature means for the buyer, the numbers that matter, then the real price and how to see it. Nothing invented: no fake discounts, deadlines or claims about its condition.' : explaining ? (kind === 'vehicle' ? 'Teaches first: is this kind of car right for you, what it suits, what to check before buying any used car. Then where to see this one.' : 'Teaches first: what it is, who it’s for, how to use it, what to check. Then where to get it. People save and share these, and that brings followers.') : kind === 'vehicle' ? 'Each feature on the photo that shows it, with a line about what it means for the driver. Then the price.' : 'Shows the item and its best points, with the price. For selling.'}</small>
              </div>
            )}
            {kind === 'lunch' && (
              <div className="vx-pace">
                <span>Opening</span>
                <div className="vx-tabs">{OPENINGS.map(([v, l]) => <button key={v} type="button" disabled={!!busy} className={opening === v ? 'on' : ''} onClick={() => chooseOpening(v)}>{l}</button>)}</div>
                <small className="vx-muted">{(OPENINGS.find((x) => x[0] === opening) || OPENINGS[0])[2]}</small>
              </div>
            )}
            {hasOpening(script.slides) && (
              <div className="vx-pace">
                <span>Sound effects</span>
                <div className="vx-tabs">{[[true, 'On'], [false, 'Off']].map(([v, l]) => <button key={l} type="button" disabled={!!busy} className={ticks === v ? 'on' : ''} onClick={() => chooseTicks(v)}>{l}</button>)}</div>
                <button type="button" className="btn small" onClick={() => { stopFx.current?.(); setOpen(null); setPace(secs); setReplay((n) => n + 1); stopFx.current = playEffects(script.slides, videoLength(script.slides)) }}>▶ Play with sound</button>
                <small className="vx-muted">{ticks ? 'A few soft effects, no music: a light tick and soft taps in the opening, a soft pop as the price appears, a gentle chime on the promise. Tap “Play with sound” to hear them with the preview.' : 'Off: no sound effects, only your voice (and any nasheed).'}</small>
              </div>
            )}
            <div className="vx-pace">
              <span>Your voice</span>
              <div className="vx-tabs">{[[true, 'Studio voice'], [false, 'As recorded']].map(([v, l]) => <button key={l} type="button" disabled={!!busy} className={studio === v ? 'on' : ''} onClick={() => chooseStudio(v)}>{l}</button>)}</div>
              <small className="vx-muted">{studio ? 'Your recording is cleaned up: room noise between words turned down, warmer and clearer, the same volume all through. Record close to the phone, in a room with curtains or a sofa.' : 'Your voice exactly as the phone recorded it.'}</small>
            </div>
            <div className="vx-pace">
              <span>Length</span>
              <div className="vx-tabs">{[[false, 'Full video'], [true, '30-second ad']].map(([v, l]) => <button key={l} type="button" disabled={!!busy} className={short === v ? 'on' : ''} onClick={() => chooseShort(v)}>{l}</button>)}</div>
              <small className="vx-muted">{short ? `${script.slides.length} of ${scenes.length} scenes, about ${Math.round(videoLength(script.slides))} seconds: the opening, the best features and the price. For adverts and Reels.` : `All ${scenes.length} scenes, about ${Math.round(videoLength(script.slides))} seconds.`}</small>
            </div>
            <div className="vx-pace">
              <span>Each scene stays</span>
              <div className="vx-tabs">{PACES.map((p) => <button key={p} type="button" disabled={!!busy} className={secs === p ? 'on' : ''} onClick={() => { setSecs(p); try { localStorage.setItem(paceKey, String(p)) } catch { /* ignore */ } }}>{p}s</button>)}</div>
              <small className="vx-muted">With your voice, each scene waits for you instead.</small>
            </div>
            <SoundPicker sounds={sounds} setSounds={setSounds} sound={sound} setSound={setSound} music={music} fetching={fetching} length={videoLength(script.slides || [])} fast={fast()} toast={toast} busy={!!busy} />
            <section className="vx-card-block">
              <div className="between"><h3>Voice-over script</h3><button type="button" className="vx-btn ghost" onClick={() => copy(script.voice, 'Script')}>Copy</button></div>
              <p className="vx-video-script">{script.voice}</p>
              <p className="vx-muted tiny">Tap “Make it with my voice” and read this while the video plays (about {Math.round(videoLength(script.slides))} seconds). Or record your voice in CapCut or TikTok over the silent video.</p>
            </section>
            <section className="vx-card-block">
              <div className="between"><h3>Caption</h3><button type="button" className="vx-btn ghost" onClick={() => copy(script.caption, 'Caption')}>Copy</button></div>
              <p className="vx-video-script">{script.caption}</p>
            </section>
          </div>
        </div>
      )}
    </div>
  )
}

const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`

// Your own nasheeds or qasa'id (voices only), added from the phone once and
// chosen for each video made without your voice. You pick where it starts;
// it loops to the length of the video and fades out at the end.
function SoundPicker({ sounds, setSounds, sound, setSound, music, fetching, length, fast: quick, toast, busy }) {
  const player = useRef(null)
  const [adding, setAdding] = useState('')
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkText, setLinkText] = useState('')
  const [playing, setPlaying] = useState(false)
  const [at, setAt] = useState(0)
  const url = useMemo(() => (music ? URL.createObjectURL(music.blob) : null), [music])
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  const stop = () => { player.current?.pause(); setPlaying(false) }
  // Plays the chosen part, as long as the video, then stops.
  const listen = () => {
    const a = player.current
    if (!a) return
    if (playing) return stop()
    a.currentTime = sound?.start || 0
    a.play().then(() => setPlaying(true), () => toast('This phone cannot play that sound', true))
  }
  const onTime = () => {
    const a = player.current
    if (!a) return
    setAt(a.currentTime)
    if (playing && music && music.seconds > length && a.currentTime >= (sound?.start || 0) + length) stop()
  }
  const setStart = (start) => {
    setSound({ ...sound, start })
    if (playing && player.current) player.current.currentTime = start
  }
  const progress = (word) => (p) => setAdding(`${word} ${Math.round((p || 0) * 100)}%`)
  const added = async (s) => {
    setSounds(await listSounds())
    setSound({ id: s.id, start: 0 })
    toast(`${s.name} added`)
  }
  const add = async (file) => {
    if (!file) return
    const video = file.type?.startsWith('video/')
    setAdding(video ? 'Taking out the sound…' : 'Adding…')
    try { await added(await addSound(file, { onProgress: progress(video ? 'Taking out the sound' : 'Making it smaller') })) } catch (e) { toast(e.message, true) }
    setAdding('')
  }
  const fromLink = async () => {
    if (!linkText.trim()) return
    setAdding('Getting it…')
    try { await added(await addSoundFromLink(linkText, { onProgress: progress('Taking out the sound') })); setLinkText(''); setLinkOpen(false) } catch (e) { toast(e.message, true) }
    setAdding('')
  }
  const remove = async () => {
    if (!music || !window.confirm(`Remove "${music.name}"? It goes from every phone.`)) return
    stop(); await removeSound(music); setSounds(await listSounds()); setSound(null)
  }
  return (
    <section className="vx-card-block vx-sound">
      <h3>Background sound</h3>
      <p className="vx-muted tiny">Add a nasheed or qasida with voices only: a sound file, a video (only its sound is kept), or a link. It plays for the whole video, from the part you choose; with your voice, softly underneath.</p>
      <div className="vx-tabs vx-sound-list">
        <button type="button" disabled={busy} className={!music ? 'on' : ''} onClick={() => { stop(); setSound(null) }}>No sound</button>
        {sounds.map((x) => <button key={x.id} type="button" disabled={busy} className={sound?.id === x.id ? 'on' : ''} onClick={() => { stop(); setSound({ id: x.id, start: sound?.id === x.id ? sound.start || 0 : 0 }) }}>♪ {x.name}{x.online ? '' : ' (this phone)'}</button>)}
      </div>
      <div className="vx-sound-adds">
        <label className={`vx-sound-add ${adding ? 'busy' : ''}`}>+ From phone<input type="file" disabled={!!adding} accept="audio/*,.mp3,.m4a,.aac,.wav,.ogg,.opus" hidden onChange={(e) => { add(e.target.files?.[0]); e.target.value = '' }} /></label>
        <label className={`vx-sound-add ${adding ? 'busy' : ''}`}>+ From a video<input type="file" disabled={!!adding} accept="video/*,.mp4,.mov,.3gp" hidden onChange={(e) => { add(e.target.files?.[0]); e.target.value = '' }} /></label>
        <button type="button" className={`vx-sound-add ${linkOpen ? 'on' : ''}`} disabled={!!adding} onClick={() => setLinkOpen(!linkOpen)}>+ From a link</button>
      </div>
      {adding && <p className="vx-sound-busy"><span className="vx-spin" /> {adding}</p>}
      {linkOpen && (
        <div className="vx-sound-link">
          <input type="url" inputMode="url" placeholder="https://… link of the MP3 or video file" value={linkText} onChange={(e) => setLinkText(e.target.value)} />
          <button type="button" className="vx-btn primary" disabled={!!adding || !linkText.trim()} onClick={fromLink}>Add</button>
          <small className="vx-muted tiny">Paste the link of the file itself (it usually ends in .mp3 or .mp4). On the <a href="https://archive.org/search?query=nasheed+acapella&and%5B%5D=mediatype%3A%22audio%22" target="_blank" rel="noreferrer">Internet Archive</a>, open a nasheed, then copy the link under Download options. YouTube, TikTok and Facebook do not allow it.</small>
        </div>
      )}
      {fetching && <p className="vx-sound-busy"><span className="vx-spin" /> Getting the sound…</p>}
      {music && (
        <div className="vx-sound-part">
          <SoundWave sound={music} start={sound.start || 0} length={length} onStart={setStart} at={playing ? at : null} />
          <div className="vx-sound-actions">
            <button type="button" className="vx-btn outline" onClick={listen}>{playing ? '■ Stop' : '▶ Play this part'}</button>
            <button type="button" className="vx-btn ghost" onClick={remove}>Remove</button>
          </div>
          <audio ref={player} src={url || undefined} preload="auto" onEnded={stop} onTimeUpdate={onTime} />
          {!quick && <p className="vx-muted tiny">This phone makes videos the slower way, which cannot add a sound yet.</p>}
        </div>
      )}
      <p className="vx-muted tiny">Use recordings you are allowed to share. TikTok and Facebook may mute a sound they recognise.</p>
    </section>
  )
}

// Choose the part of the sound, like on Instagram or WhatsApp: the whole
// sound as a wave, the part that plays (as long as the video) lit up; drag
// it along. While it plays, a line moves through the part.
function SoundWave({ sound, start, length, onStart, at }) {
  const [wave, setWave] = useState(null)
  const box = useRef(null)
  const drag = useRef(null)
  useEffect(() => { let alive = true; setWave(null); soundWave(sound, sound.blob).then((w) => { if (alive) setWave(w) }, () => { if (alive) setWave([]) }); return () => { alive = false } }, [sound])
  const total = Math.max(1, sound.seconds)
  const part = Math.min(total, Math.max(1, length))
  const max = Math.max(0, total - part)
  const left = (start / total) * 100
  const width = (part / total) * 100
  const fromX = (clientX, grab) => {
    const r = box.current.getBoundingClientRect()
    const x = (clientX - r.left) / r.width * total - grab
    onStart(Math.round(Math.min(max, Math.max(0, x))))
  }
  const down = (e) => {
    if (!box.current || max <= 0) return
    const r = box.current.getBoundingClientRect()
    const t = (e.clientX - r.left) / r.width * total
    // Grabbing inside the lit part moves it from where you hold it; tapping
    // elsewhere centres the part there.
    drag.current = t >= start && t <= start + part ? t - start : part / 2
    e.currentTarget.setPointerCapture?.(e.pointerId)
    fromX(e.clientX, drag.current)
  }
  const move = (e) => { if (drag.current != null) fromX(e.clientX, drag.current) }
  const up = () => { drag.current = null }
  return (
    <div className="vx-wave-wrap">
      <div className="vx-wave-head"><b>{mmss(start)} – {mmss(Math.min(total, start + part))}</b><span>{max > 0 ? 'Drag to choose the part that plays' : 'Shorter than the video: it repeats'}</span></div>
      <div className="vx-wave" ref={box} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} role="slider" aria-label="Part of the sound that plays" aria-valuemin={0} aria-valuemax={max} aria-valuenow={start}
        tabIndex={0} onKeyDown={(e) => { if (e.key === 'ArrowLeft') onStart(Math.max(0, start - 1)); if (e.key === 'ArrowRight') onStart(Math.min(max, start + 1)) }}>
        <div className="vx-wave-bars">
          {(wave || Array.from({ length: 160 }, () => 0.15)).map((v, i, all) => {
            const pos = (i / all.length) * 100
            const on = pos >= left && pos <= left + width
            return <span key={i} className={on ? 'on' : ''} style={{ height: `${Math.max(8, v * 100)}%` }} />
          })}
        </div>
        <div className="vx-wave-part" style={{ left: `${left}%`, width: `${width}%` }} />
        {at != null && <div className="vx-wave-head-line" style={{ left: `${(at / total) * 100}%` }} />}
      </div>
      <div className="vx-wave-foot"><span>0:00</span><span>{mmss(total)}</span></div>
    </div>
  )
}

// What the AI found in the photos, in one line, with a way to ask again.
function AiCheck({ ai, again, toggle, isKept, car, guide, setGuide }) {
  if (ai.state === 'idle') return null
  return (
    <div className={`vx-ai is-${ai.state}`} role="status">
      {ai.state === 'writing' && <><span className="vx-spin" /><span>{ai.pitch ? 'AI is writing the advert: the hook, what each feature means for the buyer, the numbers that matter…' : ai.explain ? 'AI is writing the lesson: what it is, who it’s for, how to use it, what to check…' : 'AI is looking at the dishes and writing the lunch video from the plan…'}</span></>}
      {ai.state === 'done' && ai.explain && (
        <span>
          {ai.pitch ? <><b>✨ AI wrote this advert.</b> {ai.count} scenes that make the case from real facts, ending with the real price and how to see it. Change any scene's words if you want. </> : <><b>✨ AI wrote this explainer.</b> {ai.count} scenes, about a minute or more, that teach first and sell last: {car ? 'the generation, who it suits, engines, owning it in Zambia, known weak points to check, what to ask the seller' : 'how it works, the types, how to choose, how to use it, care, tips'}. Anything about this one comes from its listing. Prices, hype and promises about its condition are left out.</>}
          {ai.late ? ' You had already changed the scenes, so nothing was replaced; tap Write again to use it.' : ''}
        </span>
      )}
      {ai.state === 'done' && ai.lunch && (
        <span>
          <b>✨ AI wrote this lunch video.</b> {ai.count} scenes, told as an offer: the problem it solves, the food, and why it is easy to say yes. Every price, time and discount was checked against the plan; nothing made up.
          {ai.late ? ' You had already changed the scenes, so nothing was replaced; tap Write again to use it.' : ''}
        </span>
      )}
      {ai.state === 'checking' && <><span className="vx-spin" /><span>AI is looking at the photos{ai.steps > 1 ? ` (${Math.min(ai.step + 1, ai.steps)} of ${ai.steps} batches)` : ''} to find each feature…</span></>}
      {ai.state === 'done' && !ai.lunch && !ai.explain && (
        <span>
          <b>✨ AI checked the photos.</b>{' '}
          {ai.total ? `${ai.found} of ${ai.total} listed ${car ? 'features' : 'points'} are on a photo that shows them.` : 'It picked the best opening photo and put the photos in a good order.'}
          {car && ai.unseen.length ? ` Not seen in any photo: ${ai.unseen.join(', ')}. ${ai.unseen.length > 1 ? 'They are' : 'It is'} listed on an "Also has" card instead of over a wrong photo.` : ''}
          {!car && ai.total > ai.found ? ' The others (like taste or feel) stay as words over a general photo.' : ''}
          {ai.maybe ? ` ${ai.maybe} marked "not sure": have a look in Change scenes.` : ''}
          {ai.late ? ' You had already changed the scenes, so nothing was moved; tap Check again to use it.' : ''}
        </span>
      )}
      {ai.state === 'done' && !ai.lunch && !ai.explain && ai.spotted.length > 0 && (
        <div className="vx-ai-seen">
          <small>The AI also saw these in the photos. Tap to leave one out (or put a &ldquo;not sure&rdquo; one in):</small>
          <div>{ai.spotted.map((f) => <button key={f.feature} type="button" className={isKept(f) ? 'on' : ''} onClick={() => toggle(f)}>{isKept(f) ? '✓ ' : '+ '}{f.feature}{f.sure === 'maybe' ? ' (not sure)' : ''}</button>)}</div>
        </div>
      )}
      {ai.state === 'error' && <span>{ai.explain ? `The AI could not write the explainer (${ai.note}). The video uses the listing’s own words.` : `The AI photo check did not work: ${ai.note}`}</span>}
      {ai.state !== 'checking' && ai.state !== 'writing' && (ai.lunch || ai.explain) && (
        <label className="vx-ai-guide">
          <span>Tell the AI what you want (optional), then tap Write again</span>
          <textarea rows={2} maxLength={400} value={guide} onChange={(e) => setGuide(e.target.value)} placeholder="e.g. Start with the price. Mention the 7 seats and the tow bar. Make it shorter and more exciting." />
        </label>
      )}
      {ai.state !== 'checking' && ai.state !== 'writing' && <button type="button" className="vx-btn ghost" onClick={again}>{ai.lunch || ai.explain ? (guide?.trim() ? 'Write again with my notes' : 'Write again') : 'Check again'}</button>}
    </div>
  )
}

// "2021 Toyota Fortuner - car advert 10 Dec 2026.mp4" instead of a long
// number: the title, what kind of video it is, and the day it was made.
const KIND_NAME = { vehicle: 'car advert', product: 'product advert', lunch: 'lunch advert', market: 'ZaMarket advert' }
function videoFileName(v) {
  const clean = (t) => String(t || '').replace(/[\\/:*?"<>|#%{}^~[\]`]+/g, ' ').replace(/\s+/g, ' ').trim()
  const title = clean(v.title || v.slug || 'ZaMarket video').slice(0, 70).trim()
  const kind = KIND_NAME[v.kind] || 'video'
  const day = new Date(v.createdAt || Date.now()).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  return `${title} - ${kind} ${day}.mp4`
}

// What the academy needs to know about a video: when its closing card starts
// and what stands on it. Kept when the sound is changed.
const kitOf = (v) => v.kit || (v.spec?.script ? { endAt: knowsCard(v) ? cardStart(v) : null, end: v.spec.script.end } : null)

// "My videos" folded into one bar: what is being made and how many are
// ready. Tap it and the list opens on its own, with every video you made.
function MyVideos({ videos, copy, toast, kit, team = false }) {
  const [giving, setGiving] = useState(null)
  const [given, setGiven] = useState(0)
  const [open, setOpen] = useState(false)
  const [nasheedFor, setNasheedFor] = useState(null)
  const [adding, setAdding] = useState(null)
  if (!videos.length) return null
  const making = videos.find((v) => v.status === 'making' || v.status === 'stopping')
  const waiting = videos.filter((v) => v.status === 'waiting').length
  const fresh = videos.filter((v) => v.status === 'ready' && !v.seen).length
  // Phones get the share sheet (save to gallery, WhatsApp, TikTok); a PC
  // downloads straight away. Either way the file carries the video's name.
  const save = async (v) => {
    const file = new File([v.blob], videoFileName(v), { type: 'video/mp4' })
    const phone = window.matchMedia?.('(pointer: coarse)').matches
    if (phone && canShareFile(file)) return shareFile(file)
    const a = document.createElement('a'); a.href = v.url; a.download = file.name; a.click()
  }
  const when = (t) => new Date(t).toLocaleString('en-ZM', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  // A nasheed added to a finished video: the picture is kept as it is, only
  // the sound is new. The result is kept as a new video beside the old one.
  const addNasheed = async (v) => {
    if (!kit.music) return toast('Choose a nasheed first', true)
    setAdding({ id: v.id, p: 0 })
    try {
      // A video that already has a nasheed: swap it (start from the sound
      // without the old one), never one nasheed on top of another.
      const base = v.plain ? (await replaceSound(v.blob, v.plain === 'silent' ? null : v.plain)).blob : v.blob
      const r = await withNasheed(base, kit.music.blob, kit.sound?.start || 0, (p) => setAdding({ id: v.id, p }))
      await keepVideo({ title: `${v.title.replace(/ · (with nasheed|no background sound)$/, '')} · with nasheed`, slug: v.slug, kind: v.kind, caption: v.caption, blob: r.blob, seconds: r.seconds, plain: v.plain || r.plain || 'silent', kit: kitOf(v) })
      setNasheedFor(null)
      toast('Done: the video with the nasheed is at the top of the list')
    } catch (e) { toast(e.message || 'The nasheed could not be added', true) } finally { setAdding(null) }
  }
  // Take the background sound off again: the same picture with the sound it
  // had before (your voice or the AI voice), or silent if it had none.
  const dropSound = async (v) => {
    setAdding({ id: v.id, p: 0 })
    try {
      const r = await replaceSound(v.blob, v.plain === 'silent' ? null : v.plain, (p) => setAdding({ id: v.id, p }))
      await keepVideo({ title: `${v.title.replace(/ · (with nasheed|no background sound)$/, '')} · no background sound`, slug: v.slug, kind: v.kind, caption: v.caption, blob: r.blob, seconds: r.seconds, kit: kitOf(v) })
      toast('Done: the video without the background sound is at the top of the list')
    } catch (e) { toast(e.message || 'The sound could not be taken off', true) } finally { setAdding(null) }
  }
  return (
    <>
      <button type="button" className={`vx-videos-bar ${making ? 'is-making' : ''}`} onClick={() => setOpen(true)}>
        <span className="vx-videos-icon" aria-hidden="true">▶</span>
        <span className="vx-videos-text">
          <b>My videos <em>{videos.filter((v) => v.status === 'ready').length}</em></b>
          <small>{making ? `Making a video… ${Math.round((making.progress || 0) * 100)}%${waiting ? ` · ${waiting} waiting` : ''}` : waiting ? `${waiting} waiting to be made` : fresh ? `${fresh} new, ready to share` : 'Tap to see, share or add a nasheed'}</small>
          {making && <span className="vx-myvideo-bar"><span style={{ width: `${Math.round((making.progress || 0) * 100)}%` }} /></span>}
        </span>
        <span className="vx-videos-go" aria-hidden="true">›</span>
      </button>
      {open && (
        <Modal title="My videos" onClose={() => { if (!adding) { setOpen(false); setNasheedFor(null) } }}>
          <div className="vx vx-myvideos">
            <p className="vx-muted tiny">Kept on this phone. While one is being made you can go to another page; if the phone pauses it, it carries on when you come back.</p>
            {team && <GivenList toast={toast} tick={given} />}
            <ul>
              {videos.map((v) => (
                <li key={v.id} className={`vx-myvideo is-${v.status}`}>
                  {v.url ? <video src={v.url} controls controlsList="nodownload" playsInline preload="metadata" /> : (
                    <div className="vx-myvideo-wait">
                      {v.status === 'failed' ? <b>!</b> : <span className="vx-spin" />}
                      <small>{v.status === 'making' ? `${Math.round((v.progress || 0) * 100)}%` : v.status === 'waiting' ? 'Waiting' : v.status === 'stopping' ? 'Stopping' : 'Stopped'}</small>
                    </div>
                  )}
                  <div className="vx-myvideo-body">
                    <strong>{v.title}</strong>
                    <small className="vx-muted">{when(v.createdAt)}{v.status === 'ready' && v.size ? ` · ${Math.round(v.seconds || 0) || ''}${v.seconds ? 's · ' : ''}${(v.size / 1048576).toFixed(1)} MB` : ''}</small>
                    {v.status === 'making' && <div className="vx-myvideo-bar"><span style={{ width: `${Math.round((v.progress || 0) * 100)}%` }} /></div>}
                    {v.status === 'waiting' && <small className="vx-muted">Starts in a moment. Paused while the phone is locked.</small>}
                    {v.status === 'failed' && <small className="vx-myvideo-error">It did not finish: {v.error || 'unknown problem'}</small>}
                    <div className="vx-myvideo-actions">
                      {v.status === 'ready' && <button type="button" className="vx-btn primary" onClick={() => save(v)}>Save or share</button>}
                      {v.status === 'ready' && <button type="button" className={`vx-btn outline ${nasheedFor === v.id ? 'on' : ''}`} disabled={!!adding} onClick={() => setNasheedFor(nasheedFor === v.id ? null : v.id)}>{v.plain ? '♪ Change the nasheed' : '♪ Add a nasheed'}</button>}
                      {v.status === 'ready' && v.plain && <button type="button" className="vx-btn outline" disabled={!!adding} onClick={() => dropSound(v)}>{adding?.id === v.id && !nasheedFor ? `Taking it off… ${Math.round(adding.p * 100)}%` : 'Remove the background sound'}</button>}
                      {v.status === 'ready' && v.caption && <><button type="button" className="vx-btn outline" onClick={() => copy(forBioApps(v.caption), 'Caption for TikTok and Instagram')}>Copy for TikTok / Instagram</button><button type="button" className="vx-btn outline" onClick={() => copy(v.caption, 'Caption for Facebook and WhatsApp')}>Copy for Facebook / WhatsApp</button></>}
                      {team && v.status === 'ready' && <button type="button" className={`vx-btn outline ${giving === v.id ? 'on' : ''}`} onClick={() => setGiving(giving === v.id ? null : v.id)}>Give to affiliates</button>}
                      {v.status === 'failed' && v.spec && !v.slow && <button type="button" className="vx-btn outline" onClick={() => retryVideo(v.id)}>Try again</button>}
                      {(v.status === 'making' || v.status === 'waiting') && <button type="button" className="vx-btn outline" onClick={() => cancelVideo(v.id)}>Cancel</button>}
                      {!['making', 'waiting', 'stopping'].includes(v.status) && <button type="button" className="vx-btn ghost" disabled={adding?.id === v.id} onClick={() => { if (window.confirm('Delete this video from this phone?')) removeVideo(v.id) }}>Delete</button>}
                    </div>
                    {team && giving === v.id && <GiveForm v={v} toast={toast} onDone={() => { setGiving(null); setGiven((n) => n + 1) }} />}
                    {nasheedFor === v.id && (
                      <div className="vx-addnasheed">
                        <SoundPicker {...kit} length={v.seconds || 30} fast toast={toast} busy={!!adding} />
                        <button type="button" className="vx-btn primary big" disabled={!kit.music || !!adding} onClick={() => addNasheed(v)}>
                          {adding?.id === v.id ? `Adding the nasheed… ${Math.round(adding.p * 100)}%` : 'Add it to this video'}
                        </button>
                        <small className="vx-muted">The video is not made again: the picture stays exactly as it is. If it has a voice, the nasheed plays softly under it and comes up when the voice is quiet. The original stays in your list too.</small>
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </Modal>
      )}
    </>
  )
}

const TYPES = [['', 'Photo with words'], ['photo', 'Photo only'], ['collage', 'Photo grid'], ['specs', 'Specifications card']]

// The scenes, in order. Tap one to change its photo, words and what you
// will say; add scenes from the listing's own details.
function SceneEditor({ parts, scenes, left = [], open, setOpen, update, move, remove, add, restart, choosing, setChoosing, busy, close }) {
  const [adding, setAdding] = useState(false)
  if (!parts) return null
  const specsBlock = parts.blocks.find((b) => b.id === 'specs')
  const used = new Set(scenes.map((x) => x.line))
  return (
    <section className="vx-card-block vx-scenes">
      <div className="between"><h3>Scenes</h3><button type="button" className="vx-btn ghost" onClick={close}>Done</button></div>
      <p className="vx-muted tiny">Tap a scene to change its photo, words or specifications. The video above shows that scene while you change it.</p>
      <ol className="vx-scene-list">
        {scenes.map((sc, i) => {
          const isOpen = open === sc.id
          const mode = sc.type === 'specs' ? 'specs' : sc.type === 'collage' ? 'collage' : sc.line || sc.kicker ? '' : 'photo'
          const kind = TYPES.find(([t]) => t === mode)[1]
          return (
            <li key={sc.id} className={isOpen ? 'on' : ''}>
              <div className="vx-scene-row">
                <button type="button" className="vx-scene-main" disabled={busy} onClick={() => setOpen(isOpen ? null : sc.id)}>
                  <span className="vx-scene-n">{i + 1}</span>
                  {sc.photo || sc.photos?.[0] ? <img src={sc.photo || sc.photos[0]} alt="" /> : <span className="vx-scene-nophoto">No photo</span>}
                  <span className="vx-scene-text"><strong>{sc.type === 'specs' ? (sc.kicker === 'Also has' ? `Also has: ${(sc.rows || []).map((r) => r[0]).join(', ')}` : 'Specifications card') : sc.line || (sc.type === 'collage' ? 'Photo grid' : 'Photo only')}</strong><small>{sc.seen ? <em className="vx-scene-ai">✨ AI saw this in the photo</em> : sc.ai === 'yes' && sc.checked ? <em className="vx-scene-ai">✓ AI: this photo shows it</em> : sc.feature && !sc.checked ? <em className="vx-scene-check">{sc.ai === 'maybe' ? 'AI is not sure: check the photo' : 'Check the photo shows it'}</em> : sc.kicker === 'Also has' ? 'Not seen in any photo' : kind}{left.includes(sc.id) && <em className="vx-scene-out"> · Not in the 30-second ad</em>}</small></span>
                </button>
                <span className="vx-scene-tools">
                  <button type="button" aria-label="Move up" disabled={busy || i === 0} onClick={() => move(i, -1)}>↑</button>
                  <button type="button" aria-label="Move down" disabled={busy || i === scenes.length - 1} onClick={() => move(i, 1)}>↓</button>
                  <button type="button" aria-label="Remove scene" disabled={busy} onClick={() => remove(sc.id)}>✕</button>
                </span>
              </div>
              {isOpen && (
                <div className="vx-scene-edit">
                  <div className="vx-tabs">{TYPES.filter(([t]) => (t !== 'specs' || specsBlock) && (t !== 'collage' || parts.photos.length > 1)).map(([t, l]) => <button key={t || 'words'} type="button" className={mode === t ? 'on' : ''}
                    onClick={() => update(sc.id, t === 'specs' ? { type: 'specs', kicker: 'Specifications', rows: sc.rows || specsBlock?.scene.rows || [] }
                      : t === 'photo' ? { type: '', kicker: '', line: '', sub: '' }
                        : t === 'collage' ? { type: 'collage', photos: sc.photos?.length ? sc.photos : [...new Set([sc.photo, ...parts.photos].filter(Boolean))].slice(0, 4) }
                          : { type: '', line: sc.line || 'Your words here' })}>{l}</button>)}</div>

                  <span className="vx-field-label">{mode === 'collage' ? `Photos in the grid (${(sc.photos || []).length} of 4, tap to add or remove)` : 'Photo'}</span>
                  {sc.feature && !sc.checked && choosing?.id !== sc.id && <p className="vx-scene-hint">Does this photo show “{sc.line}”? If not, tap the one that does.</p>}
                  {choosing?.id === sc.id && <p className="vx-scene-hint">{choosing.hint}</p>}
                  <div className="vx-photo-strip">
                    {mode === 'collage' ? parts.photos.map((p) => {
                      const has = (sc.photos || []).includes(p)
                      return <button key={p} type="button" className={has ? 'on' : ''} disabled={!has && (sc.photos || []).length >= 4} onClick={() => update(sc.id, { photos: has ? sc.photos.filter((u) => u !== p) : [...(sc.photos || []), p] })}><img src={p} alt="" /></button>
                    }) : (
                      <>
                        {parts.photos.map((p) => <button key={p} type="button" className={sc.photo === p ? 'on' : ''} onClick={() => { update(sc.id, { photo: p, checked: true, ...(sc.type === 'room' && sc.spot !== undefined && p !== sc.photo ? { spot: null, shot: 'inside' } : {}) }); setChoosing(null) }}><img src={p} alt="" /></button>)}
                        <button type="button" className={!sc.photo ? 'on none' : 'none'} onClick={() => { update(sc.id, { photo: null }); setChoosing(null) }}>None</button>
                      </>
                    )}
                  </div>

                  {sc.type === 'specs' ? (
                    <div className="vx-spec-pick">
                      <span className="vx-field-label">What the card shows</span>
                      {(specsBlock?.allRows || []).map(([label, value]) => {
                        const on = (sc.rows || []).some((r) => r[0] === label)
                        return (
                          <label key={label}><input type="checkbox" checked={on} onChange={() => update(sc.id, { rows: on ? sc.rows.filter((r) => r[0] !== label) : [...(sc.rows || []), [label, value]].sort((a, b) => specsBlock.allRows.findIndex((r) => r[0] === a[0]) - specsBlock.allRows.findIndex((r) => r[0] === b[0])) })} />
                            <span>{label}</span><b>{value}</b></label>
                        )
                      })}
                    </div>
                  ) : mode === '' || mode === 'collage' ? (
                    <div className="vx-fields">
                      <label className="vx-field"><span className="vx-field-label">Small heading</span><input value={sc.kicker || ''} maxLength={40} onChange={(e) => update(sc.id, { kicker: e.target.value })} placeholder="e.g. Highlights" /></label>
                      <label className="vx-field"><span className="vx-field-label">Main words</span><input value={sc.line || ''} maxLength={70} onChange={(e) => update(sc.id, { line: e.target.value })} /></label>
                      <label className="vx-field"><span className="vx-field-label">Second line (price, place…)</span><input value={sc.sub || ''} maxLength={50} onChange={(e) => update(sc.id, { sub: e.target.value })} /></label>
                    </div>
                  ) : null}
                  {sc.type === 'room' && sc.spot !== undefined && sc.photo && <SpotPick photo={sc.photo} spot={sc.spot} name={sc.line} ring={wantsRing(sc)} disabled={busy} onChange={(spot) => update(sc.id, { spot, ring: true })} onRing={(ring) => update(sc.id, { ring })} />}
                  <label className="vx-field"><span className="vx-field-label">What you will say (shown while you record)</span><textarea rows={2} value={sc.say || ''} maxLength={300} onChange={(e) => update(sc.id, { say: e.target.value })} placeholder="Optional" /></label>
                  <button type="button" className="vx-btn outline" onClick={() => setOpen(null)}>Done</button>
                </div>
              )}
            </li>
          )
        })}
      </ol>
      {!scenes.length && <p className="vx-muted">No scenes yet. Add one below.</p>}

      {!adding ? (
        <div className="vx-scene-foot">
          <button type="button" className="vx-btn outline" disabled={busy} onClick={() => setAdding(true)}>+ Add a scene</button>
          <button type="button" className="vx-btn ghost" disabled={busy} onClick={restart}>Back to automatic</button>
        </div>
      ) : (
      <div className="vx-add">
        <div className="between"><span className="vx-field-label">Add a scene{open ? ' after the open one' : ''}</span><button type="button" className="vx-btn ghost" onClick={() => setAdding(false)}>Close</button></div>
        <div className="vx-add-chips">
          <button type="button" disabled={busy} onClick={() => { add({ label: 'Photo', scene: { kicker: '', line: '', sub: '', say: '' } }); setAdding(false) }}>+ Photo</button>
          {parts.blocks.filter((b) => !b.feature).map((b) => <button key={b.id} type="button" disabled={busy} onClick={() => { add(b); setAdding(false) }}>+ {b.label}</button>)}
        </div>
        {parts.blocks.some((b) => b.feature) && (
          <>
            <span className="vx-field-label">Features from the listing</span>
            <div className="vx-add-chips">
              {parts.blocks.filter((b) => b.feature).map((b) => <button key={b.id} type="button" className={used.has(b.scene.line) ? 'used' : ''} disabled={busy} onClick={() => { add(b); setAdding(false) }}>+ {b.label}</button>)}
            </div>
          </>
        )}
      </div>
      )}
    </section>
  )
}

// Where the feature is in its photo: the camera moves in there and draws the
// ring. Tap the right place to move it.
function SpotPick({ photo, spot, name, ring, disabled, onChange, onRing }) {
  const tap = (e) => {
    const r = e.currentTarget.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width; const y = (e.clientY - r.top) / r.height
    onChange({ x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000, w: spot?.w || 0.24, h: spot?.h || 0.16 })
  }
  const size = (k) => onChange({ ...spot, w: Math.min(0.9, Math.max(0.05, spot.w * k)), h: Math.min(0.9, Math.max(0.05, spot.h * k)) })
  return (
    <div className="vx-spot">
      <span className="vx-field-label">Where is “{String(name || '').replace(/\.$/, '')}”? Tap it on the photo</span>
      <button type="button" className="vx-spot-photo" disabled={disabled} onClick={tap} aria-label="Tap where the feature is"><img src={photo} alt="" draggable="false" />{spot && ring && <i style={{ left: `${(spot.x - spot.w / 2) * 100}%`, top: `${(spot.y - spot.h / 2) * 100}%`, width: `${spot.w * 100}%`, height: `${spot.h * 100}%` }} />}</button>
      {spot && !ring && <div className="btn-row"><button type="button" className="vx-btn outline" disabled={disabled} onClick={() => onRing(true)}>Put a ring on it</button></div>}
      {spot && ring && <div className="btn-row"><button type="button" className="vx-btn outline" disabled={disabled} onClick={() => size(0.8)}>Smaller ring</button><button type="button" className="vx-btn outline" disabled={disabled} onClick={() => size(1.25)}>Bigger ring</button><button type="button" className="vx-btn ghost" disabled={disabled} onClick={() => onRing(false)}>No ring</button></div>}
    </div>
  )
}

// Read the script and record it in one go. Practise as often as you like,
// listen back, record again; when it sounds right, it goes into the video
// with each scene placed where you start its line. A recording made with
// another app works too.
// Today's post: the weekly plan, so there is always something to post.
// Each day has its kind of video; the item is the one you made a video of
// longest ago (never one you used this week if another is there), so the
// whole shop takes its turn and you never run out.
const PLAN = {
  1: { kind: 'lunch', label: 'Lunch video', why: 'Monday is when offices plan the week' },
  2: { kind: 'product', style: 'explain', label: 'Explain a product', why: 'Teaching posts get saved and shared, and bring followers' },
  3: { kind: 'product', style: 'pitch', short: true, label: 'Product advert, 30 seconds', why: 'Show one product and its price' },
  4: { kind: 'vehicle', style: 'pitch', label: 'A car for sale', why: 'One car from ZaMarket Motors' },
  5: { kind: 'vehicle', style: 'explain', label: 'Explain a car', why: 'Buyers save what helps them choose' },
  6: { kind: 'product', style: 'pitch', food: true, label: 'Food and cakes', why: 'Weekend treats sell on Saturday' },
  0: { kind: 'market', label: 'Marketplace video', why: 'Invite shoppers, sellers or affiliates' },
}
// Every kind of video, any day. (Kind and style are what the maker uses.)
const CHOICES = [
  { key: 'car-room', kind: 'vehicle', style: 'room', label: 'Car showroom', note: 'The lights come on, you walk round it and get in' },
  { key: 'car-explain', kind: 'vehicle', style: 'explain', label: 'Explain a car', note: 'Teach: is it right for you, what to check' },
  { key: 'car-ad', kind: 'vehicle', style: 'pitch', label: 'Car advert', note: 'AI-written pitch: why it’s the one, then the price' },
  { key: 'prod-explain', kind: 'product', style: 'explain', label: 'Explain a product', note: 'What it is, who it’s for, how to use it' },
  { key: 'prod-ad', kind: 'product', style: 'pitch', label: 'Product advert', note: 'AI-written pitch: why they need it, then the price' },
  { key: 'lunch', kind: 'lunch', label: 'Lunch video', note: 'The weekly lunch for offices' },
  { key: 'market', kind: 'market', label: 'Marketplace video', note: 'Invite shoppers, sellers or affiliates' },
]
const USED = 'zm-content-used'
const usedMap = () => { try { return JSON.parse(localStorage.getItem(USED) || '{}') } catch { return {} } }
const markUsed = (id) => { if (!id) return; const m = usedMap(); m[id] = Date.now(); try { localStorage.setItem(USED, JSON.stringify(m)) } catch { /* full */ } }
const FOOD_RE = /cake|food|pastr|bak|snack|meal|bread|cookie|biscuit|juice|lunch|cupcake|dough|samosa|pizza/i
function nextFor(items, plan, skip = []) {
  const used = usedMap()
  let list = (items || []).filter((x) => !skip.includes(x.id))
  if (plan.food) { const f = list.filter((x) => FOOD_RE.test(`${x.category || ''} ${x.name || ''}`)); if (f.length) list = f }
  return [...list].sort((a, b) => (used[a.id] || 0) - (used[b.id] || 0))[0] || null
}

const OPENINGS = [
  ['busy', 'Busy day', '“Meetings. Deadlines. No time for lunch?” lands line by line, then the food rises in with the answer. Starts with the pain busy working people feel, so they keep watching.'],
  ['food', 'Food first', 'Your best dish fills the screen from the very first second, and “Lunch at work, sorted for the week.” lands word by word with the price.'],
  ['clock', '12:30 clock', 'A ticking clock runs to 12:30, “What’s for lunch today?”, then the food rises in.'],
]

const TONE_HINT = {
  lunch: 'Warm and smiling, like telling a colleague about a lunch you love.',
  vehicle: 'Calm and confident, like a trusted dealer walking someone round the car.',
  product: 'Friendly and upbeat, like recommending something you really like.',
  market: 'Warm and inviting, like welcoming someone into your shop.',
}
function ReadScript({ script, endSay, kind, busy, onUse, hearAi, hearing, toast, close }) {
  const [phase, setPhase] = useState('ready') // ready | count | rec | done
  const [count, setCount] = useState(0)
  const [take, setTake] = useState(null)
  const [secs, setSecs] = useState(0)
  const rec = useRef(null)
  const lines = [...script.slides.map((x) => [x.kicker || x.line || '', x.say || '']), ['End', endSay || '']].filter(([, s]) => s)
  useEffect(() => () => { rec.current?.stop?.(); if (take?.url) URL.revokeObjectURL(take.url) }, [take])
  useEffect(() => {
    if (phase !== 'rec') return
    const at = performance.now()
    const id = setInterval(() => setSecs((performance.now() - at) / 1000), 250)
    return () => clearInterval(id)
  }, [phase])
  const start = async () => {
    let mic
    try { mic = await openMic() } catch (e) { return toast(/Permission|NotAllowed/i.test(e.name || e.message) ? 'Allow the microphone to record your voice.' : e.message, true) }
    setPhase('count')
    for (const n of [3, 2, 1]) { setCount(n); await sleep(1000) }
    setCount(0)
    const type = pickAudio()
    const r = new MediaRecorder(mic, type ? { mimeType: type, audioBitsPerSecond: 128000 } : undefined)
    const chunks = []
    r.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data) }
    r.onstop = () => {
      mic.getTracks().forEach((x) => x.stop())
      const blob = new Blob(chunks, { type: (r.mimeType || type || 'audio/webm').split(';')[0] })
      setTake({ blob, url: URL.createObjectURL(blob) }); setPhase('done')
    }
    rec.current = r; r.start(500); setSecs(0); setPhase('rec')
  }
  const stop = () => rec.current?.state === 'recording' && rec.current.stop()
  const again = () => { if (take?.url) URL.revokeObjectURL(take.url); setTake(null); setPhase('ready') }
  const upload = (f) => { if (!f) return; if (take?.url) URL.revokeObjectURL(take.url); setTake({ blob: f, url: URL.createObjectURL(f), name: f.name }); setPhase('done') }
  return (
    <section className="vx-card-block vx-read">
      <div className="between"><h3>Read the script</h3><button type="button" className="vx-btn ghost" onClick={close} disabled={phase === 'rec'}>Close</button></div>
      <p className="vx-muted tiny"><b>How to say it:</b> {TONE_HINT[kind] || TONE_HINT.product} Hold the phone a hand’s width from your mouth. <b>Take a breath (about one second) between lines</b>: that is how each scene finds its place.</p>
      <ol className={`vx-read-lines ${phase === 'rec' ? 'live' : ''}`}>
        {lines.map(([label, say], i) => <li key={i}><small>{label}</small><span>{say}</span></li>)}
      </ol>
      {phase === 'count' && <div className="vx-read-count">{count}</div>}
      {phase === 'ready' && (
        <div className="vx-read-actions">
          <button type="button" className="vx-btn primary big" disabled={busy} onClick={start}>● Record</button>
          <button type="button" className="vx-btn ghost" disabled={busy || hearing?.loading} onClick={hearAi}>{hearing?.loading ? 'Reading…' : hearing?.url ? '■ Stop' : '▶ Hear the AI read it first'}</button>
          <label className="vx-btn ghost">Use a recording from my phone<input type="file" hidden accept="audio/*,video/*,.m4a,.mp3,.aac,.wav,.ogg,.opus,.amr" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} /></label>
        </div>
      )}
      {phase === 'rec' && (
        <div className="vx-read-actions">
          <span className="vx-rec-dot">● Recording {Math.floor(secs / 60)}:{String(Math.floor(secs % 60)).padStart(2, '0')}</span>
          <button type="button" className="vx-btn primary big" onClick={stop}>■ Stop</button>
        </div>
      )}
      {phase === 'done' && take && (
        <div className="vx-read-actions">
          <audio controls src={take.url} preload="auto" />
          {take.name && <small className="vx-muted">{take.name}</small>}
          <button type="button" className="vx-btn primary big" disabled={busy} onClick={() => onUse(take.blob)}>Use this recording</button>
          <button type="button" className="vx-btn ghost" disabled={busy} onClick={again}>Record again</button>
        </div>
      )}
    </section>
  )
}

// Talk freely: record yourself explaining the item the way you would to a
// friend (from your own notes, or none). No scenes to follow and no Next to
// tap. Then the AI writes down what you said, with the time of every word,
// and picks for each moment the scene or photo that shows what you are
// talking about. You see the plan, can change any moment, and make it.
const TALK_TIPS = {
  vehicle: 'For example: what car it is, the year and mileage, the engine, inside (seats, screen, space), what it is good for, the price, and where to see it.',
  product: 'For example: what it is, who it is for, how you use it, what makes it good, the price, and how to order.',
  lunch: 'For example: what is on the menu, who it is for, the price for the week, how delivery works, and how to book.',
  market: 'For example: what ZaMarket is, what people can find, how ordering and delivery work, and the website.',
}
function TalkFreely({ pick, title, kind, script, photos, busy, onMake, toast, close }) {
  const noteKey = `zm-talk-notes-${pick?.id || 'x'}`
  const [notes, setNotes] = useState(() => { try { return localStorage.getItem(noteKey) || '' } catch { return '' } })
  const saveNotes = (v) => { setNotes(v); try { localStorage.setItem(noteKey, v) } catch { /* full */ } }
  const [phase, setPhase] = useState('ready') // ready | count | rec | done | hearing | editing | plan
  const [count, setCount] = useState(0)
  const [take, setTake] = useState(null)
  const [secs, setSecs] = useState(0)
  const [heard, setHeard] = useState(null) // { words, moments }
  const [plan, setPlan] = useState(null) // moments with .show
  const [changing, setChanging] = useState(null)
  const [captions, setCaptions] = useState(() => { try { return localStorage.getItem('zm-talk-captions') !== 'off' } catch { return true } })
  const chooseCaptions = (v) => { setCaptions(v); try { localStorage.setItem('zm-talk-captions', v ? 'on' : 'off') } catch { /* ignore */ } }
  const rec = useRef(null)
  useEffect(() => () => { rec.current?.stop?.(); if (take?.url) URL.revokeObjectURL(take.url) }, [take])
  useEffect(() => {
    if (phase !== 'rec') return
    const at = performance.now()
    const id = setInterval(() => setSecs((performance.now() - at) / 1000), 250)
    return () => clearInterval(id)
  }, [phase])
  const start = async () => {
    let mic
    try { mic = await openMic() } catch (e) { return toast(/Permission|NotAllowed/i.test(e.name || e.message) ? 'Allow the microphone to record your voice.' : e.message, true) }
    setPhase('count')
    for (const n of [3, 2, 1]) { setCount(n); await sleep(1000) }
    setCount(0)
    const type = pickAudio()
    // A modest bitrate keeps a 3-minute talk small enough to send.
    const r = new MediaRecorder(mic, type ? { mimeType: type, audioBitsPerSecond: 64000 } : undefined)
    const chunks = []
    r.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data) }
    r.onstop = () => {
      mic.getTracks().forEach((x) => x.stop())
      const blob = new Blob(chunks, { type: (r.mimeType || type || 'audio/webm').split(';')[0] })
      setTake({ blob, url: URL.createObjectURL(blob) }); setPhase('done')
    }
    rec.current = r; r.start(500); setSecs(0); setPhase('rec')
  }
  const stop = () => rec.current?.state === 'recording' && rec.current.stop()
  const again = () => { if (take?.url) URL.revokeObjectURL(take.url); setTake(null); setHeard(null); setPlan(null); setPhase('ready') }
  const upload = (f) => {
    if (!f) return
    if (f.size > 5_400_000) return toast('That file is too big to send. Record here instead (it is much smaller), or use a recording under about 3 minutes.', true)
    if (take?.url) URL.revokeObjectURL(take.url)
    setTake({ blob: f, url: URL.createObjectURL(f), name: f.name }); setHeard(null); setPlan(null); setPhase('done')
  }
  const listen = async () => {
    try {
      let h = heard
      if (!h) {
        setPhase('hearing')
        h = await hearTalk(take.blob, { title, words: notes.split(/[\n,.]/).map((x) => x.trim()).filter((x) => x && x.length < 40).slice(0, 20) })
        setHeard(h)
      }
      setPhase('editing')
      const r = await editTalk(h.moments, { title, slides: script.slides, photos })
      setPlan(r.moments); setPhase('plan')
    } catch (e) { toast(e.message, true); setPhase('done') }
  }
  const visual = (show) => {
    if (show === 'end') return { label: 'End card: the link and QR code', img: null }
    if (show.startsWith('p')) return { label: `Photo ${Number(show.slice(1)) + 1}`, img: photos[Number(show.slice(1))] }
    const sc = script.slides[Number(show.slice(1))]
    return { label: sc ? (sc.type === 'specs' ? 'Specifications card' : sc.type === 'offer' ? 'Price card' : sc.line || sc.kicker || `Scene ${Number(show.slice(1)) + 1}`) : '?', img: sc?.photo || sc?.photos?.[0] || null }
  }
  const options = [...script.slides.map((_, i) => `s${i}`), ...photos.map((_, i) => `p${i}`), 'end']
  const setShow = (n, show) => { setPlan((p) => p.map((m, i) => (i === n ? { ...m, show } : m))); setChanging(null) }
  const at = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`
  const make = async () => { if (await onMake({ file: take.blob, words: heard.words, moments: plan, captions })) close() }
  const recording = phase === 'rec' || phase === 'count'
  return (
    <section className="vx-card-block vx-read vx-talk">
      <div className="between"><h3>Talk freely</h3><button type="button" className="vx-btn ghost" onClick={close} disabled={recording}>Close</button></div>
      {(phase === 'ready' || recording) && (
        <>
          <p className="vx-muted tiny">Explain it your way, at your own pace: add anything that makes it interesting. Nothing moves while you talk. When you stop, the AI listens and cuts the video to your voice, showing what you talk about as you say it.</p>
          <label className="vx-talk-notes">
            <small>Your points (optional, only you see them)</small>
            <textarea rows={recording ? 8 : 5} value={notes} onChange={(e) => saveNotes(e.target.value)} placeholder={TALK_TIPS[kind] || TALK_TIPS.product} readOnly={recording} />
          </label>
        </>
      )}
      {phase === 'count' && <div className="vx-read-count">{count}</div>}
      {phase === 'ready' && (
        <div className="vx-read-actions">
          <button type="button" className="vx-btn primary big" disabled={busy} onClick={start}>● Record</button>
          <label className="vx-btn ghost">Use a recording from my phone<input type="file" hidden accept="audio/*,video/*,.m4a,.mp3,.aac,.wav,.ogg,.opus" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} /></label>
          <small className="vx-muted">Up to about 3 minutes. 30–90 seconds works best for TikTok and Reels.</small>
        </div>
      )}
      {phase === 'rec' && (
        <div className="vx-read-actions">
          <span className="vx-rec-dot">● Recording {at(secs)}</span>
          <button type="button" className="vx-btn primary big" onClick={stop}>■ Stop</button>
        </div>
      )}
      {phase === 'done' && take && (
        <div className="vx-read-actions">
          <audio controls src={take.url} preload="auto" />
          {take.name && <small className="vx-muted">{take.name}</small>}
          <button type="button" className="vx-btn primary big" disabled={busy} onClick={listen}>Cut the video to my voice</button>
          <button type="button" className="vx-btn ghost" disabled={busy} onClick={again}>Record again</button>
        </div>
      )}
      {(phase === 'hearing' || phase === 'editing') && (
        <div className="vx-ai is-checking"><span className="vx-spin" /><span>{phase === 'hearing' ? 'The AI is writing down what you said, word by word…' : 'Choosing what shows for each moment, looking at the photos…'}</span></div>
      )}
      {phase === 'plan' && plan && (
        <>
          <p className="vx-muted tiny">This is what shows while you talk. Tap a moment to change its picture.</p>
          <ol className="vx-talk-plan">
            {plan.map((m, i) => {
              const v = visual(m.show)
              return (
                <li key={i}>
                  <button type="button" className={changing === i ? 'on' : ''} onClick={() => setChanging(changing === i ? null : i)}>
                    <span className="vx-talk-thumb">{v.img ? <img src={v.img} alt="" loading="lazy" /> : <b>{m.show === 'end' ? 'END' : 'Aa'}</b>}</span>
                    <span className="vx-talk-said"><small>{at(m.start)} · {v.label}</small>“{m.text}”</span>
                  </button>
                  {changing === i && (
                    <div className="vx-talk-pick">
                      {options.map((o) => { const x = visual(o); return <button key={o} type="button" className={m.show === o ? 'on' : ''} onClick={() => setShow(i, o)} title={x.label}>{x.img ? <img src={x.img} alt="" loading="lazy" /> : <b>{o === 'end' ? 'END' : 'Aa'}</b>}<small>{x.label}</small></button> })}
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
          <div className="vx-pace">
            <span>Your words on screen</span>
            <div className="vx-tabs">{[[true, 'Captions on'], [false, 'Off']].map(([v, l]) => <button key={l} type="button" className={captions === v ? 'on' : ''} onClick={() => chooseCaptions(v)}>{l}</button>)}</div>
            <small className="vx-muted">{captions ? 'What you say appears as you say it, the word you are saying in violet. Most people watch with the sound off.' : 'No captions; the scenes keep their own words.'}</small>
          </div>
          <div className="vx-read-actions">
            <audio controls src={take.url} preload="auto" />
            <button type="button" className="vx-btn primary big" disabled={busy} onClick={make}>{busy ? 'Making…' : 'Make the video'}</button>
            <button type="button" className="vx-btn ghost" disabled={busy} onClick={listen}>Let the AI choose again</button>
            <button type="button" className="vx-btn ghost" disabled={busy} onClick={again}>Record again</button>
          </div>
        </>
      )}
    </section>
  )
}

// Photo slides: every scene as a still picture, with the logo, plus the end
// card with the link and QR code. For TikTok photo posts, WhatsApp Status,
// Stories and Facebook: people swipe through them at their own pace, and
// educational ones get saved and shared.
function PhotoSlides({ script, assets, slug, caption, copy, close }) {
  const [pics, setPics] = useState(null)
  useEffect(() => {
    let alive = true
    ;(async () => {
      const S = sceneSeconds()
      const total = script.slides.length * S
      const times = [...script.slides.map((_, i) => i * S + Math.min(S - 0.3, Math.max(S * 0.8, 3.2))), total + 2.5]
      const out = []
      for (const [n, t] of times.entries()) {
        const c = document.createElement('canvas'); c.width = W; c.height = H
        drawFrame(c.getContext('2d'), t, script.slides, assets.imgs, assets.end)
        const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.92))
        out.push({ blob, url: URL.createObjectURL(blob), name: `${String(slug).slice(0, 40)}-${String(n + 1).padStart(2, '0')}.jpg` })
        await new Promise((ok) => setTimeout(ok, 0))
      }
      if (alive) setPics(out); else out.forEach((p) => URL.revokeObjectURL(p.url))
    })()
    return () => { alive = false }
  }, [script, assets, slug])
  useEffect(() => () => pics?.forEach((p) => URL.revokeObjectURL(p.url)), [pics])
  const files = () => pics.map((p) => new File([p.blob], p.name, { type: 'image/jpeg' }))
  const canShareAll = () => { try { return !!navigator.canShare?.({ files: files() }) } catch { return false } }
  const shareAll = async () => { try { await navigator.share({ files: files(), title: 'ZaMarket' }) } catch { /* closed */ } }
  const saveAll = () => pics.forEach((p, i) => setTimeout(() => { const a = document.createElement('a'); a.href = p.url; a.download = p.name; a.click() }, i * 350))
  return (
    <Modal title="Photo slides" onClose={close}>
      <div className="vx vx-slides">
        <p className="vx-muted tiny">One picture per scene, then the end card with the link. Post them together as a TikTok photo post, on WhatsApp Status, as Stories or on Facebook. Change the words in Change scenes and make them again.</p>
        {!pics ? <div className="vx-ai is-checking"><span className="vx-spin" /><span>Making the slides…</span></div> : (
          <>
            <div className="vx-slides-grid">{pics.map((p, i) => <a key={p.url} href={p.url} download={p.name} className="vx-slide"><img src={p.url} alt={`Slide ${i + 1}`} /><small>{i + 1}</small></a>)}</div>
            <div className="vx-myvideo-actions">
              {canShareAll() ? <button type="button" className="vx-btn primary big" onClick={shareAll}>Share all {pics.length}</button> : null}
              <button type="button" className={`vx-btn ${canShareAll() ? 'outline' : 'primary big'}`} onClick={saveAll}>Save all {pics.length} to the phone</button>
              {caption && <><button type="button" className="vx-btn outline" onClick={() => copy(forBioApps(caption), 'Caption for TikTok and Instagram')}>Copy for TikTok / Instagram</button><button type="button" className="vx-btn outline" onClick={() => copy(caption, 'Caption for Facebook and WhatsApp')}>Copy for Facebook / WhatsApp</button></>}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}


// The cook's picture for lunch videos (e.g. an illustration of the cook at
// work). Kept for the plan in Settings; not shown on the lunch page, where
// only real kitchen photos go.
function CookPicture({ deal, url, busy, current, onSaved }) {
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const save = async (next) => {
    const map = { ...current }
    if (next) map[deal.id] = next; else delete map[deal.id]
    const { error } = await supabase.from('settings').upsert({ key: 'video_cook_pictures', value: map })
    if (error) throw new Error(error.message)
    onSaved(map)
  }
  const pickFile = async (file) => {
    if (!file) return
    setSaving(true)
    try {
      const img = await createImageBitmap(file)
      const k = Math.min(1, 1600 / Math.max(img.width, img.height))
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9))
      await save(await uploadBlob(blob))
      toast('The cook’s picture is in the video')
    } catch (e) { toast(e.message || 'Could not add the picture', 'error') } finally { setSaving(false) }
  }
  return (
    <div className="vx-pace">
      <span>Cook’s picture</span>
      <div className="vx-tabs">
        <label className={`vx-sound-add ${saving ? 'busy' : ''}`}>{saving ? 'Adding…' : url ? 'Change picture' : '+ Add a picture'}<input type="file" accept="image/*" hidden disabled={busy || saving} onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = '' }} /></label>
        {url && <button type="button" disabled={busy || saving} onClick={() => save('').catch((e) => toast(e.message, 'error'))}>Remove</button>}
      </div>
      <small className="vx-muted">{url ? 'Shown when the video introduces the cook. Only in videos, not on the lunch page.' : 'Shown when the video introduces the cook, e.g. a picture of them cooking. Without one, the first kitchen photo is used.'}</small>
    </div>
  )
}


// An affiliate asks the team to read their video with the AI voice (or to
// make a video for them). The founder gets an email; the request shows in the
// founder's video maker.
function AskAiVoice({ kind, pick, toast }) {
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [mine, setMine] = useState(null)
  const load = () => supabase.from('video_requests').select('id,kind,status,reply,created_at,product_id,deal_id').order('created_at', { ascending: false }).limit(20).then(({ data }) => setMine(data || []), () => setMine([]))
  useEffect(() => { load() }, [])
  const send = async (what) => {
    setSending(true)
    const { error } = await supabase.rpc('request_video', { p_kind: what, p_product: kind === 'lunch' ? null : pick.id, p_deal: kind === 'lunch' ? pick.id : null, p_note: note.trim() || null })
    setSending(false)
    if (error) return toast(error.message, true)
    setNote(''); toast('Sent. We will make it and send it to you.'); load()
  }
  const here = (mine || []).filter((x) => x.product_id === pick?.id || x.deal_id === pick?.id)
  return (
    <section className="vx-card-block vx-aivoice">
      <h3>Want the AI voice?</h3>
      <p className="vx-muted tiny">The AI voice is made by the ZaMarket team. Ask for it here and we read this video with a professional voice and send it to you. Or record your own voice above: it is ready straight away.</p>
      <textarea className="vx-ai-guide-text" rows={2} maxLength={400} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything we should say or show? (optional)" />
      <div className="vx-tabs">
        <button type="button" disabled={sending} onClick={() => send('ai_voice')}>{sending ? 'Sending…' : 'Ask for the AI voice'}</button>
        <button type="button" disabled={sending} onClick={() => send('video')}>Ask us to make a video</button>
      </div>
      {here.length > 0 && <small className="vx-muted">{here.map((x) => `${x.kind === 'ai_voice' ? 'AI voice' : 'Video'}: ${x.status === 'open' ? 'waiting' : x.status === 'done' ? 'done' : 'not possible'}${x.reply ? ` (${x.reply})` : ''}`).join(' · ')}</small>}
    </section>
  )
}

// For the team: what affiliates asked for (oldest first), with a way to open
// the listing (with their link) and mark it done.
function VideoRequests({ onOpen }) {
  const toast = useToast()
  const [list, setList] = useState(null)
  const load = () => supabase.from('video_requests').select('id,kind,note,status,created_at,product_id,deal_id,reseller:resellers(full_name,code),product:products(name),deal:meal_deals(title)').eq('status', 'open').order('created_at').then(({ data, error }) => setList(error ? [] : data || []), () => setList([]))
  useEffect(() => { load() }, [])
  if (!list?.length) return null
  const answer = async (r, status) => {
    const reply = status === 'declined' ? window.prompt('Why not? (the affiliate sees this)') || '' : ''
    const { error } = await supabase.rpc('answer_video_request', { p_id: r.id, p_status: status, p_reply: reply || null })
    if (error) return toast(error.message, true)
    toast(status === 'done' ? 'Marked done. Send the video to the affiliate on WhatsApp.' : 'Answered'); load()
  }
  return (
    <section className="vx-card-block">
      <h3>Affiliates are asking ({list.length})</h3>
      <ul className="vx-requests">
        {list.map((r) => (
          <li key={r.id}>
            <div><b>{r.reseller?.full_name || 'An affiliate'}</b>: {r.kind === 'ai_voice' ? 'AI voice for' : 'a video of'} {r.product?.name || r.deal?.title || 'a listing'}{r.note ? <small className="vx-muted"> · “{r.note}”</small> : null}</div>
            <div className="vx-tabs">
              <button type="button" onClick={() => onOpen(r)}>Open</button>
              <button type="button" onClick={() => answer(r, 'done')}>Done</button>
              <button type="button" onClick={() => answer(r, 'declined')}>Can’t</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
