import { useEffect, useRef, useState } from 'react'

type SpeechResult = { isFinal: boolean; 0: { transcript: string } }
type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean
  start: () => void; stop: () => void; abort: () => void
  onresult: ((event: { resultIndex: number; results: ArrayLike<SpeechResult> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
}
type SpeechWindow = Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
export function useAssistantVoice(onText: (text: string) => void, enabled: boolean) {
  const active = useRef<Recognition | null>(null)
  const [listening, setListening] = useState(false)
  const [error, setError] = useState('')
  const [language, setLanguage] = useState('en-KE')
  const speechWindow = typeof window === 'undefined' ? null : window as SpeechWindow
  const Constructor = speechWindow?.SpeechRecognition ?? speechWindow?.webkitSpeechRecognition
  useEffect(() => {
    if (!enabled && active.current) { const r = active.current; active.current = null; r.abort(); setListening(false) }
  }, [enabled])
  useEffect(() => () => { const r = active.current; active.current = null; r?.abort() }, [])
  function toggle() {
    if (active.current) { active.current.stop(); return }
    if (!enabled || !Constructor) return
    setError('')
    const r = new Constructor(); active.current = r
    r.lang = language; r.continuous = false; r.interimResults = false
    r.onresult = (event) => {
      if (active.current !== r) return
      let text = ''
      for (let i=event.resultIndex;i<event.results.length;i++) if (event.results[i].isFinal) text += `${event.results[i][0].transcript} `
      if (text.trim()) onText(text.trim())
    }
    r.onerror = () => { if (active.current === r) { setError('Voice input unavailable. Check microphone permissions or type instead.'); active.current=null; setListening(false) } }
    r.onend = () => { if (active.current === r) { active.current=null; setListening(false) } }
    try { r.start(); setListening(true) } catch { active.current=null; setListening(false); setError('Could not start voice input.') }
  }
  return { available: Boolean(Constructor), listening, error, language, setLanguage, toggle }
}
