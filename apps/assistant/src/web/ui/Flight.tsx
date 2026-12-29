import './flight.css';

/** A folded note follows the dotted line used for upcoming plans. */
export function Flight() {
  return (
    <svg className="flight" viewBox="0 0 240 134" aria-hidden="true" focusable="false">
      <circle cx="151" cy="64" r="61" fill="currentColor" opacity=".06" />
      <circle cx="151" cy="64" r="48" fill="currentColor" opacity=".08" />
      <circle cx="185" cy="38" r="21" fill="#ffbd83" />
      <path
        d="M9 115c39 11 92-5 78-29-11-18-33 3-12 14 15 8 36 0 52-21"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeDasharray="3 5"
        strokeLinecap="round"
      />
      <g className="plane" strokeLinejoin="round" strokeWidth="2">
        <path fill="#8389ff" stroke="#8389ff" d="M93 54 182 23 122 68Z" />
        <path fill="#3838ae" stroke="#3838ae" d="m122 68 60-45-57 67Z" />
        <path fill="#aba9ff" stroke="#aba9ff" d="m125 90 7-18 16 4Z" />
        <path fill="#5253ef" stroke="#5253ef" d="m132 72 50-49-18 69Z" />
        <path fill="none" stroke="#e1e3ff" d="m117 60 23-13M159 84l4-17" strokeLinecap="round" />
      </g>
      <path
        fill="currentColor"
        d="M70 29q2 10 10 11-8 2-10 11-1-9-10-11 9-1 10-11m132 44q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8"
      />
      <circle cx="51" cy="66" r="3" fill="#ffa366" />
      <circle cx="83" cy="18" r="2" fill="currentColor" />
    </svg>
  );
}
