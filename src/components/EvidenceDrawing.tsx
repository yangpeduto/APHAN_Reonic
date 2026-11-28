export function EvidenceDrawing({ kind }: { kind: string }) {
  return (
    <svg
      viewBox="0 0 400 270"
      role="img"
      aria-label={`Schematischer Beispielbeleg: ${kind === 'tank' ? 'Speicher' : kind === 'cabinet' ? 'Zählerschrank' : 'Hausanschlusskasten'}`}
      className="evidence-drawing"
    >
      <defs>
        <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
          <path d="M24 0H0V24" fill="none" stroke="currentColor" opacity=".08" />
        </pattern>
      </defs>
      <rect width="400" height="270" fill="url(#grid)" />
      <path d="M30 229H370M65 36V229M342 36V229" fill="none" stroke="currentColor" opacity=".2" />
      {kind === 'tank' ? (
        <g stroke="currentColor" strokeWidth="3" fill="none">
          <path d="M151 76V203Q151 222 200 222T249 203V76M151 76C151 49 249 49 249 76S151 103 151 76Z" />
          <path d="M177 61V33H106V195M224 61V42H286V211M162 222V231M238 222V231" />
          <rect x="178" y="124" width="44" height="39" rx="3" />
          <circle cx="200" cy="142" r="9" />
          <path d="M200 142L205 137" />
          <path d="M256 145H309" strokeDasharray="4 5" opacity=".5" />
          <text x="264" y="133" stroke="none" fill="currentColor" fontSize="12">
            Nutzung?
          </text>
        </g>
      ) : (
        <g stroke="currentColor" strokeWidth="3" fill="none">
          <path d="M180 28V53M216 28V53M179 220V246M217 220V246" />
          <rect x="115" y="53" width="170" height="167" rx="5" />
          <rect x="130" y="68" width="140" height="136" rx="2" />
          {kind === 'cabinet' ? (
            <>
              <rect x="151" y="82" width="97" height="48" />
              <rect x="166" y="94" width="67" height="16" />
              {[156, 199, 242].map((x) => (
                <g key={x}>
                  <circle cx={x} cy="168" r="13" />
                  <circle cx={x} cy="168" r="5" />
                </g>
              ))}
            </>
          ) : (
            <>
              <path d="M162 111H237V166H162Z" />
              <path d="M181 105V174M217 105V174" />
              <path d="M143 190H254" />
            </>
          )}
          <circle cx="278" cy="138" r="2" />
        </g>
      )}
      <text x="30" y="256" fill="currentColor" opacity=".65" fontSize="11">
        Schematische Illustration · kein Originalfoto
      </text>
    </svg>
  );
}
