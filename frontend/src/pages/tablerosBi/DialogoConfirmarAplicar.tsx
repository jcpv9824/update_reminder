import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

/*
  Diálogo accesible (role="dialog", aria-modal, título asociado, Escape, foco atrapado y
  devuelto al cerrar). No usa <dialog>.showModal para funcionar igual en jsdom.
*/
export default function DialogoConfirmarAplicar({
  titulo,
  children,
  textoConfirmar,
  ocupado,
  onConfirmar,
  onCancelar,
}: {
  titulo: string;
  children: ReactNode;
  textoConfirmar: string;
  ocupado: boolean;
  onConfirmar: () => void;
  onCancelar: () => void;
}) {
  const caja = useRef<HTMLDivElement>(null);
  const cancelar = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const anterior = document.activeElement as HTMLElement | null;
    cancelar.current?.focus();
    return () => anterior?.focus?.();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && !ocupado) {
      event.stopPropagation();
      onCancelar();
      return;
    }
    if (event.key !== "Tab" || !caja.current) return;
    const enfocables = Array.from(caja.current.querySelectorAll<HTMLElement>("button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex='-1'])"));
    if (enfocables.length === 0) return;
    const primero = enfocables[0];
    const ultimo = enfocables[enfocables.length - 1];
    if (event.shiftKey && document.activeElement === primero) {
      event.preventDefault();
      ultimo.focus();
    } else if (!event.shiftKey && document.activeElement === ultimo) {
      event.preventDefault();
      primero.focus();
    }
  }

  return (
    <div className="tbi-dialogo-fondo">
      <div
        ref={caja}
        className="tbi-dialogo"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tbi-dialogo-titulo"
        onKeyDown={onKeyDown}
      >
        <h2 id="tbi-dialogo-titulo">{titulo}</h2>
        {children}
        <div className="acciones-formulario">
          <button type="button" ref={cancelar} onClick={onCancelar} disabled={ocupado}>Cancelar</button>
          <button type="button" className="primario" onClick={onConfirmar} disabled={ocupado}>
            {ocupado ? "Escribiendo..." : textoConfirmar}
          </button>
        </div>
      </div>
    </div>
  );
}
