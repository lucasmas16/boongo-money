/**
 * Conde Boongo — o vampiro executivo de pegada rapper, mascote do app.
 * Terno + gravata (executivo), óculos escuros e corrente de ouro com cifrão (rapper),
 * presas e capa de gola alta (vampiro). A expressão (mood) e a cor do halo refletem
 * a saúde financeira: feliz (verde), neutro, preocupado (âmbar), triste (vermelho).
 */
export type Mood = 'feliz' | 'neutro' | 'preocupado' | 'triste'

const HALO: Record<Mood, string> = {
  feliz: 'text-emerald-500',
  neutro: 'text-emerald-600',
  preocupado: 'text-amber-500',
  triste: 'text-red-600',
}

export function Mascot({ size = 160, mood = 'neutro' }: { size?: number; mood?: Mood }) {
  return (
    <svg width={size} height={size} viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label={`Conde Boongo (${mood})`}>
      {/* halo / disco de fundo — cor conforme o humor */}
      <circle cx="100" cy="100" r="96" className={HALO[mood]} fill="currentColor" opacity="0.12" />
      <circle cx="100" cy="100" r="96" className={HALO[mood]} fill="none" stroke="currentColor" strokeWidth="2" opacity="0.4" />

      {/* capa de gola alta (vampiro) */}
      <path d="M44 200 C44 150 70 132 100 132 C130 132 156 150 156 200 Z" fill="#16121d" />
      <path d="M70 138 C58 150 52 168 52 200 L70 200 C70 175 74 152 84 140 Z" fill="#2a1f3a" />
      <path d="M130 138 C142 150 148 168 148 200 L130 200 C130 175 126 152 116 140 Z" fill="#2a1f3a" />
      <path d="M74 132 L70 104 L92 128 Z" fill="#3a2b52" />
      <path d="M126 132 L130 104 L108 128 Z" fill="#3a2b52" />

      {/* terno */}
      <path d="M68 142 L100 158 L132 142 L138 200 L62 200 Z" fill="#23232e" />
      <path d="M88 140 L100 158 L112 140 L112 200 L88 200 Z" fill="#eef0f6" />
      <path d="M88 140 L100 158 L84 176 L80 146 Z" fill="#1a1a22" />
      <path d="M112 140 L100 158 L116 176 L120 146 Z" fill="#1a1a22" />
      <path d="M100 158 L94 168 L100 200 L106 168 Z" fill="#cb2a2a" />

      {/* corrente de ouro com pingente cifrão (rapper) */}
      <path d="M82 150 Q100 172 118 150" fill="none" stroke="#f4c430" strokeWidth="4" strokeLinecap="round" />
      <path d="M82 150 Q100 172 118 150" fill="none" stroke="#ffe88a" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="100" cy="176" r="9" fill="#f4c430" stroke="#b8860b" strokeWidth="1.5" />
      <text x="100" y="181" textAnchor="middle" fontSize="12" fontWeight="bold" fill="#7a5c00" fontFamily="Arial, sans-serif">$</text>

      {/* pescoço */}
      <rect x="90" y="118" width="20" height="20" rx="5" fill="#e7dcea" />

      {/* cabeça (pele pálida de vampiro) */}
      <path d="M68 86 C68 56 80 40 100 40 C120 40 132 56 132 86 C132 112 118 128 100 128 C82 128 68 112 68 86 Z" fill="#ece2ee" />
      <path d="M68 84 L60 78 L70 92 Z" fill="#ece2ee" />
      <path d="M132 84 L140 78 L130 92 Z" fill="#ece2ee" />

      {/* cabelo preto com pico de viúva (widow's peak) */}
      <path d="M66 84 C64 52 80 34 100 34 C120 34 136 52 134 84 C134 70 124 58 100 58 C76 58 66 70 66 84 Z" fill="#15141c" />
      <path d="M92 56 L100 70 L108 56 C104 53 96 53 92 56 Z" fill="#15141c" />

      <Face mood={mood} />
    </svg>
  )
}

function Face({ mood }: { mood: Mood }) {
  return (
    <>
      {/* sobrancelhas (acima dos óculos) — dão a emoção mesmo com lentes escuras */}
      {mood === 'preocupado' && (
        <>
          <path d="M74 76 L94 81" stroke="#15141c" strokeWidth="3" strokeLinecap="round" />
          <path d="M126 76 L106 81" stroke="#15141c" strokeWidth="3" strokeLinecap="round" />
        </>
      )}
      {mood === 'triste' && (
        <>
          <path d="M74 81 L94 76" stroke="#15141c" strokeWidth="3" strokeLinecap="round" />
          <path d="M126 81 L106 76" stroke="#15141c" strokeWidth="3" strokeLinecap="round" />
        </>
      )}
      {mood === 'feliz' && (
        <>
          <path d="M74 78 Q84 74 94 78" stroke="#15141c" strokeWidth="3" strokeLinecap="round" fill="none" />
          <path d="M106 78 Q116 74 126 78" stroke="#15141c" strokeWidth="3" strokeLinecap="round" fill="none" />
        </>
      )}

      {/* óculos escuros (rapper) */}
      <rect x="72" y="82" width="24" height="15" rx="4" fill="#0a0a0e" />
      <rect x="104" y="82" width="24" height="15" rx="4" fill="#0a0a0e" />
      <rect x="96" y="87" width="8" height="3" fill="#0a0a0e" />
      {/* reflexo: cifrões dourados quando feliz, brilho azulado nos demais */}
      {mood === 'feliz' ? (
        <>
          <text x="84" y="94" textAnchor="middle" fontSize="11" fontWeight="bold" fill="#f4c430" fontFamily="Arial, sans-serif">$</text>
          <text x="116" y="94" textAnchor="middle" fontSize="11" fontWeight="bold" fill="#f4c430" fontFamily="Arial, sans-serif">$</text>
        </>
      ) : (
        <>
          <path d="M75 85 l7 0" stroke="#5b6b8c" strokeWidth="2" strokeLinecap="round" opacity="0.8" />
          <path d="M107 85 l7 0" stroke="#5b6b8c" strokeWidth="2" strokeLinecap="round" opacity="0.8" />
        </>
      )}

      {/* gota de suor (preocupado) / lágrima (triste) */}
      {mood === 'preocupado' && <path d="M133 72 q4 7 0 10 q-4 -3 0 -10 Z" fill="#7ec8f0" />}
      {mood === 'triste' && <path d="M80 99 q3 6 0 9 q-3 -3 0 -9 Z" fill="#7ec8f0" />}

      {/* boca + presas, conforme o humor */}
      {mood === 'feliz' ? (
        <>
          <path d="M84 106 Q100 126 116 106 Q100 116 84 106 Z" fill="#7a2230" />
          <path d="M88 109 L100 122 L112 109 Q100 113 88 109 Z" fill="#ffffff" opacity="0.85" />
          <path d="M90 108 L88 116 L94 109 Z" fill="#ffffff" />
          <path d="M110 108 L112 116 L106 109 Z" fill="#ffffff" />
        </>
      ) : mood === 'triste' ? (
        <>
          <path d="M86 117 Q100 106 114 117" fill="none" stroke="#7a2230" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M92 113 L89 119 L95 114 Z" fill="#ffffff" />
          <path d="M108 113 L111 119 L105 114 Z" fill="#ffffff" />
        </>
      ) : mood === 'preocupado' ? (
        <>
          <path d="M87 112 Q93 108 100 112 Q107 116 113 112" fill="none" stroke="#7a2230" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M91 110 L88 118 L94 111 Z" fill="#ffffff" />
          <path d="M109 110 L112 118 L106 111 Z" fill="#ffffff" />
        </>
      ) : (
        <>
          <path d="M86 108 Q100 118 114 108" fill="none" stroke="#7a2230" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M91 110 L88 120 L94 111 Z" fill="#ffffff" />
          <path d="M109 110 L112 120 L106 111 Z" fill="#ffffff" />
        </>
      )}
    </>
  )
}
