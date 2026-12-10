import { useCallback, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Pencil, SlidersHorizontal } from "lucide-react";
import { Alerta } from "../../components/Comunes";
import AvisoFlotante, { nuevoAviso, type Aviso } from "../../components/AvisoFlotante";
import { tiposTableroBiApi } from "./api";
import { BI_LIMITS, type BiDashboardType, type TypesResponse } from "./types";
import "./tablerosBi.css";

/*
  Tipos de tablero BI (Configuración). Maestro de los tipos que se pueden escoger en
  Implementación › Tableros BI. No hay borrado: un tipo se desactiva. ESPEC §7, §12 y §15.
*/

const QUERY_KEY = ["bi-dashboard-types"] as const;

type Formulario = { name: string; jsonType: string; menuCode: string };
const FORM_VACIO: Formulario = { name: "", jsonType: "", menuCode: "" };

const MENSAJES = {
  name: "Escriba el nombre en el portal (máximo 80 caracteres).",
  jsonType: "Escriba el tipo en la lista (máximo 50 caracteres, sin comillas).",
  menuCode: "El código de menú debe ser INF seguido de números (por ejemplo INF30) y no puede ser INF ni INF2.",
};

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Ocurrió un error inesperado.";
}

function normalizar(form: Formulario): Formulario {
  return { name: form.name.trim(), jsonType: form.jsonType.trim(), menuCode: form.menuCode.trim().toUpperCase() };
}

/** Misma validación de campos que el API (ESPEC §7 y §15.1); el API vuelve a validar. */
export function validarTipo(form: Formulario): string | null {
  const { name, jsonType, menuCode } = normalizar(form);
  if (!name || name.length > BI_LIMITS.maxTypeNameLength) return MENSAJES.name;
  if (!jsonType || jsonType.length > BI_LIMITS.maxJsonTypeLength || !/^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9][A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9 \-_.()]*$/.test(jsonType.normalize("NFC"))) return MENSAJES.jsonType;
  if (!BI_LIMITS.menuCodePattern.test(menuCode) || menuCode === "INF2") return MENSAJES.menuCode;
  return null;
}

function ordenados(types: BiDashboardType[]): BiDashboardType[] {
  return [...types].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

export default function TiposTableroBiPage() {
  const queryClient = useQueryClient();
  const [editando, setEditando] = useState<BiDashboardType | null>(null);
  const [form, setForm] = useState<Formulario>({ ...FORM_VACIO });
  const [errorFormulario, setErrorFormulario] = useState<string | null>(null);
  const [errorTabla, setErrorTabla] = useState<string | null>(null);
  const [aviso, setAviso] = useState<Aviso | null>(null);
  const cerrarAviso = useCallback(() => setAviso(null), []);

  const consulta = useQuery({ queryKey: QUERY_KEY, queryFn: tiposTableroBiApi.list });
  const tipos = ordenados(consulta.data?.types ?? []);

  function reemplazarEnCache(tipo: BiDashboardType) {
    queryClient.setQueryData<TypesResponse>(QUERY_KEY, (actual) => {
      const lista = actual?.types ?? [];
      const existe = lista.some((t) => t.id === tipo.id);
      return { types: existe ? lista.map((t) => (t.id === tipo.id ? tipo : t)) : [...lista, tipo] };
    });
  }

  function limpiarFormulario() {
    setEditando(null);
    setForm({ ...FORM_VACIO });
    setErrorFormulario(null);
  }

  const guardar = useMutation({
    mutationFn: (variables: { editando: BiDashboardType | null; datos: Formulario }) => {
      const datos = normalizar(variables.datos);
      return variables.editando
        ? tiposTableroBiApi.update(variables.editando.id, {
          ...datos,
          active: variables.editando.active,
          rowVersion: variables.editando.rowVersion,
        })
        : tiposTableroBiApi.create(datos);
    },
    onSuccess: (tipo, variables) => {
      reemplazarEnCache(tipo);
      limpiarFormulario();
      setAviso(nuevoAviso("exito", variables.editando ? `Tipo ${tipo.name} actualizado.` : `Tipo ${tipo.name} creado.`));
    },
    onError: (error) => setErrorFormulario(messageOf(error)),
  });

  const cambiarActivo = useMutation({
    mutationFn: (tipo: BiDashboardType) => tiposTableroBiApi.update(tipo.id, {
      name: tipo.name,
      jsonType: tipo.jsonType,
      menuCode: tipo.menuCode,
      active: !tipo.active,
      rowVersion: tipo.rowVersion,
    }),
    onMutate: () => setErrorTabla(null),
    onSuccess: (tipo) => {
      reemplazarEnCache(tipo);
      if (editando?.id === tipo.id) setEditando(tipo);
      setAviso(nuevoAviso("exito", tipo.active ? `Tipo ${tipo.name} activado.` : `Tipo ${tipo.name} desactivado: ya no aparece en el asistente.`));
    },
    onError: (error) => setErrorTabla(messageOf(error)),
  });

  const reordenar = useMutation({
    mutationFn: (ids: number[]) => tiposTableroBiApi.reorder(ids),
    onMutate: () => setErrorTabla(null),
    onSuccess: (respuesta) => queryClient.setQueryData<TypesResponse>(QUERY_KEY, respuesta),
    onError: (error) => setErrorTabla(messageOf(error)),
  });

  function mover(indice: number, delta: -1 | 1) {
    const destino = indice + delta;
    if (destino < 0 || destino >= tipos.length) return;
    const ids = tipos.map((t) => t.id);
    [ids[indice], ids[destino]] = [ids[destino], ids[indice]];
    reordenar.mutate(ids);
  }

  function editar(tipo: BiDashboardType) {
    setEditando(tipo);
    setForm({ name: tipo.name, jsonType: tipo.jsonType, menuCode: tipo.menuCode });
    setErrorFormulario(null);
  }

  function enviar(event: FormEvent) {
    event.preventDefault();
    const problema = validarTipo(form);
    if (problema) { setErrorFormulario(problema); return; }
    setErrorFormulario(null);
    guardar.mutate({ editando, datos: form });
  }

  const ocupadoOrden = reordenar.isPending;
  const activoCambiando = cambiarActivo.isPending ? cambiarActivo.variables?.id : undefined;
  const tipoBloqueado = Boolean(editando?.used);

  return (
    <div>
      <AvisoFlotante aviso={aviso} onCerrar={cerrarAviso} />
      <div className="tarjeta">
        <p className="tbi-miga">Configuración › Tipos de tablero BI</p>
        <div className="encabezado-pagina">
          <h1 className="tbi-titulo"><SlidersHorizontal size={22} aria-hidden="true" />Tipos de tablero BI</h1>
        </div>
        <p className="texto-ayuda" style={{ fontStyle: "normal" }}>
          Los tipos que se pueden escoger en Implementación › Tableros BI. «Tipo en la lista» es el texto exacto que se
          escribe en <code>parametros_web.PowerBiTableros</code> y que SAG Web busca; «Código de menú» es la opción de
          SAG Web que muestra ese tablero (cadena INF › INF2 › código).
        </p>

        {consulta.isLoading ? <p role="status">Cargando tipos...</p> : null}
        {consulta.isError ? <div role="alert"><Alerta tipo="error">{messageOf(consulta.error)}</Alerta></div> : null}
        {errorTabla ? <div role="alert"><Alerta tipo="error">{errorTabla}</Alerta></div> : null}

        <table className="tbi-tipos-tabla" aria-label="Tipos de tablero BI">
          <thead>
            <tr>
              <th>Orden</th>
              <th>Nombre en el portal</th>
              <th>Tipo en la lista</th>
              <th>Código de menú</th>
              <th>Activo</th>
              <th>Editar</th>
            </tr>
          </thead>
          <tbody>
            {tipos.map((tipo, indice) => (
              <tr key={tipo.id}>
                <td>
                  <span className="tbi-orden">
                    <button type="button" aria-label={`Subir ${tipo.name}`} title="Subir" onClick={() => mover(indice, -1)} disabled={ocupadoOrden || indice === 0}>
                      <ArrowUp size={14} aria-hidden="true" />
                    </button>
                    <button type="button" aria-label={`Bajar ${tipo.name}`} title="Bajar" onClick={() => mover(indice, 1)} disabled={ocupadoOrden || indice === tipos.length - 1}>
                      <ArrowDown size={14} aria-hidden="true" />
                    </button>
                  </span>
                </td>
                <td>{tipo.name}</td>
                <td><code>{tipo.jsonType}</code></td>
                <td><code>{tipo.menuCode}</code></td>
                <td>
                  <input
                    type="checkbox"
                    className="tbi-casilla"
                    aria-label={`Activo ${tipo.name}`}
                    checked={tipo.active}
                    onChange={() => cambiarActivo.mutate(tipo)}
                    disabled={activoCambiando === tipo.id}
                  />
                </td>
                <td>
                  <button type="button" aria-label={`Editar ${tipo.name}`} onClick={() => editar(tipo)}>
                    <Pencil size={14} aria-hidden="true" />Editar
                  </button>
                </td>
              </tr>
            ))}
            {consulta.isSuccess && tipos.length === 0 ? (
              <tr><td colSpan={6} className="tbi-vacio">Todavía no hay tipos de tablero.</td></tr>
            ) : null}
          </tbody>
        </table>

        <form className="tbi-formulario-tipo" onSubmit={enviar} aria-labelledby="tbi-formulario-titulo" noValidate>
          <h2 id="tbi-formulario-titulo">{editando ? `Editar ${editando.name}` : "Nuevo tipo"}</h2>
          <div className="tbi-formulario-tipo-campos">
            <div>
              <label htmlFor="tbi-tipo-nombre">Nombre en el portal<span className="tbi-requerido" aria-hidden="true">*</span></label>
              <input id="tbi-tipo-nombre" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="BI Cartera" maxLength={BI_LIMITS.maxTypeNameLength + 20} required aria-required="true" autoComplete="off" />
            </div>
            <div>
              <label htmlFor="tbi-tipo-lista">Tipo en la lista<span className="tbi-requerido" aria-hidden="true">*</span></label>
              <input
                id="tbi-tipo-lista"
                className="valor-tecnico"
                value={form.jsonType}
                onChange={(e) => setForm({ ...form, jsonType: e.target.value })}
                placeholder="Cartera"
                maxLength={BI_LIMITS.maxJsonTypeLength + 20}
                required
                aria-required="true"
                autoComplete="off"
                spellCheck={false}
                disabled={tipoBloqueado}
                aria-describedby={tipoBloqueado ? "tbi-tipo-lista-ayuda" : undefined}
              />
              {tipoBloqueado ? (
                <small id="tbi-tipo-lista-ayuda" className="texto-ayuda" style={{ fontStyle: "normal" }}>
                  Ya hay tableros escritos con este tipo: este texto no se puede cambiar.
                </small>
              ) : null}
            </div>
            <div>
              <label htmlFor="tbi-tipo-codigo">Código de menú<span className="tbi-requerido" aria-hidden="true">*</span></label>
              <input id="tbi-tipo-codigo" className="valor-tecnico" value={form.menuCode} onChange={(e) => setForm({ ...form, menuCode: e.target.value })} placeholder="INF30" maxLength={30} required aria-required="true" autoComplete="off" spellCheck={false} />
            </div>
          </div>
          {errorFormulario ? <div role="alert"><Alerta tipo="error">{errorFormulario}</Alerta></div> : null}
          <div className="acciones-formulario">
            {editando ? <button type="button" onClick={limpiarFormulario} disabled={guardar.isPending}>Cancelar edición</button> : null}
            <button type="submit" className="primario" disabled={guardar.isPending}>
              {guardar.isPending ? "Guardando..." : "Guardar tipo"}
            </button>
          </div>
        </form>

        <p className="texto-ayuda" style={{ fontStyle: "normal" }}>
          Un tipo no se borra: se desactiva. Cambiar «Tipo en la lista» de un tipo ya usado haría que SAG Web deje de
          encontrar los tableros ya escritos; por eso, si ya se usó, ese campo no se puede editar.
        </p>
      </div>
    </div>
  );
}
