"use client";export default function Error({reset}:{reset:()=>void}){return <div role="alert"><p>Team Management is unavailable.</p><button onClick={reset}>Try again</button></div>}
