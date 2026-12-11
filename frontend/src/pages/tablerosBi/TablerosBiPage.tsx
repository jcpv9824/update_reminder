import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChartColumn,
  CircleCheck,
  CircleX,
  DatabaseZap,
  Eye,
  Lock,
  Plug,
  PlugZap,
  Plus,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide-react";
import { api, type ApiError } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { Alerta } from "../../components/Comunes";
import AvisoFlotante, { nuevoAviso, type Aviso } from "../../components/AvisoFlotante";
import { DEFAULT_ROLE_DEFINITIONS, type RoleDefinition } from "../../permissionModel";
import { hasPermissionForRoleIds } from "../../permissionAccess";
import { validateDatabase } from "../LogoCompaniaPage";
import { tablerosBiApi } from "./api";
import { normalizeDashboardUrl } from "./dashboardLink";
import DialogoConfirmarAplicar from "./DialogoConfirmarAplicar";
import {
  BI_LIMITS,
  BI_PERMISSIONS,
  type ApplyResponse,
  type BiDatabase,
  type BiErrorBody,
  type BiUser,
  type DatabaseCheckResponse,
  type UsersResponse,
  type WizardType,
} from "./types";
import "./tablerosBi.css";

/*
  Tableros BI (Implementación). Asistente de 4 pasos que escribe en
  parametros_web.PowerBiTableros y da permisos en usuarios_permisos_web de la compañía.
  La contraseña de SQL vive solo en el estado de esta página: no se guarda en el
  navegador ni en el servidor y la página nunca limpia los campos de conexión.
  ESPEC: docs/tableros-bi/ESPEC_TABLEROS_BI.md §11 y §15.
*/

type Paso = 1 | 2 | 3 | 4;
const PASOS: Array<{ numero: Paso; nombre: string }> = [
  { numero: 1, nombre: "Conexión" },
  { numero: 2, nombre: "Tableros" },
  { numero: 3, nombre: "Usuarios" },
  { numero: 4, nombre: "Confirmar" },
];

const EMPTY_DATABASE: BiDatabase = { server: "", databaseName: "", username: "", password: "" };

/** Tablero por escribir en la base. */
type Pendiente = { typeId: number; name: string; jsonType: string; menuCode: string; url: string; fingerprint: string };
type Mensaje = { tipo: "error" | "exito" | "info"; texto: string };

const MSG = {
  listo: "Conexión lista. Todavía no se ha escrito nada en la base.",
  bloqueo: "No se puede continuar con esta base. No se escribió nada.",
  sinTableros: "Esta base todavía no tiene tableros.",
  noDisponible: "— no disponible en esta base",
  seleccioneTipo: "Seleccione el tipo de tablero.",
  agregueUno: "Agregue al menos un tablero para continuar.",
  truncado: "Se muestran los primeros 5.000 usuarios. Use el buscador.",
  notaUsuarios: "Solo usuarios activos y con correo. Si alguien usa un perfil, el permiso se le da al perfil.",
  sinUsuarios: "No marcó usuarios: solo se escriben los enlaces",
  sinPermiso: "No tiene permiso para aplicar tableros BI.",
  auditoria: "Los tableros se aplicaron, pero no se pudo registrar la auditoría. Avise a un administrador.",
  commitIncierto: "No fue posible confirmar si los tableros quedaron guardados (se perdió la conexión al confirmar). Pruebe la conexión de nuevo para revisar el estado antes de reintentar.",
};

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Ocurrió un error inesperado.";
}

const mismoTipo = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function databasePayload(form: BiDatabase): BiDatabase {
  return {
    server: form.server.trim(),
    databaseName: form.databaseName.trim(),
    username: form.username.trim(),
    password: form.password,
  };
}

/** Texto para buscar: minúsculas y sin tildes. */
function sinTildes(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function textoBusqueda(user: BiUser): string {
  const nitSinPuntos = user.nit.replace(/[.\s-]/g, "");
  return sinTildes(`${user.name} ${user.nit} ${nitSinPuntos} ${user.email}`);
}

/** Orden esperado tras aplicar (misma regla que mergeDashboards del API, ESPEC §4). */
function ordenEsperado(actuales: string[], agregados: string[], typeOrder: string[]): string[] {
  const items = [...actuales];
  for (const tipo of agregados) if (!items.some((t) => mismoTipo(t, tipo))) items.push(tipo);
  const posicion = (tipo: string) => typeOrder.findIndex((t) => mismoTipo(t, tipo));
  const conocidos = items.filter((t) => posicion(t) >= 0).sort((a, b) => posicion(a) - posicion(b));
  const otros = items.filter((t) => posicion(t) < 0);
  return [...conocidos, ...otros];
}

function IconoChequeo({ status }: { status: string }) {
  if (status === "ok") return <CircleCheck size={16} className="tbi-chequeo-ok" aria-hidden="true" />;
  if (status === "warn") return <TriangleAlert size={16} className="tbi-chequeo-warn" aria-hidden="true" />;
  return <CircleX size={16} className="tbi-chequeo-error" aria-hidden="true" />;
}

const ESTADO_CHEQUEO: Record<string, string> = { ok: "Correcto", warn: "Aviso", error: "Error" };

export default function TablerosBiPage() {
  const auth = useAuth();
  const [paso, setPaso] = useState<Paso>(1);
  const [database, setDatabase] = useState<BiDatabase>({ ...EMPTY_DATABASE });
  const [check, setCheck] = useState<DatabaseCheckResponse | null>(null);
  const [checkId, setCheckId] = useState(0);
  const [probando, setProbando] = useState(false);
  const [mensajeConexion, setMensajeConexion] = useState<Mensaje | null>(null);

  // Paso 2
  const [tipoId, setTipoId] = useState("");
  const [enlace, setEnlace] = useState("");
  const [pendientes, setPendientes] = useState<Pendiente[]>([]);
  const [mensajeTablero, setMensajeTablero] = useState<Mensaje | null>(null);
  const [mensajeLista, setMensajeLista] = useState<string | null>(null);
  const [vistaPrevia, setVistaPrevia] = useState<string | null>(null);
  const [verificando, setVerificando] = useState(false);

  // Paso 3
  const [respuestaUsuarios, setRespuestaUsuarios] = useState<{ checkId: number; data: UsersResponse } | null>(null);
  const usuariosDe = useRef<number | null>(null);
  const solicitudUsuarios = useRef(0);
  const [cargandoUsuarios, setCargandoUsuarios] = useState(false);
  const [errorUsuarios, setErrorUsuarios] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState("");
  const [seleccion, setSeleccion] = useState<Set<number>>(() => new Set());

  // Paso 4
  const [confirmando, setConfirmando] = useState(false);
  const [aplicando, setAplicando] = useState(false);
  const [resultado, setResultado] = useState<ApplyResponse | null>(null);
  const [mensajeGeneral, setMensajeGeneral] = useState<Mensaje | null>(null);
  const [aviso, setAviso] = useState<Aviso | null>(null);
  const cerrarAviso = useCallback(() => setAviso(null), []);

  const { data: roleResponse } = useQuery({
    queryKey: ["roles"],
    queryFn: () => api.get<RoleDefinition[]>("/roles"),
  });
  const roles = Array.isArray(roleResponse) && roleResponse.length > 0 ? roleResponse : DEFAULT_ROLE_DEFINITIONS;
  const roleIds = auth.cargando || !auth.usuario ? [] : auth.usuario.roles;
  const canApply = hasPermissionForRoleIds(roleIds, BI_PERMISSIONS.apply, roles);

  const tipos: WizardType[] = useMemo(
    () => [...(check?.types ?? [])].sort((a, b) => a.sortOrder - b.sortOrder),
    [check],
  );
  const conexionLista = Boolean(check && !check.blocking);
  const camposLlenos = Boolean(database.server.trim() && database.databaseName.trim() && database.username.trim() && database.password);

  function avisar(tipo: Aviso["tipo"], texto: string) {
    setAviso(nuevoAviso(tipo, texto));
  }

  function yaEnLaBase(jsonType: string): boolean {
    return Boolean(check?.dashboards.some((d) => mismoTipo(d.tipo, jsonType)));
  }

  function etiquetaAccion(jsonType: string): string {
    return yaEnLaBase(jsonType) ? "Reemplaza el enlace actual" : "Nuevo";
  }

  // ------------------------------------------------------------ Paso 1
  function cambiarCampo(campo: keyof BiDatabase, valor: string) {
    setDatabase((actual) => ({ ...actual, [campo]: valor }));
    // Cualquier cambio invalida la prueba de conexión.
    setCheck(null);
    setMensajeConexion(null);
    invalidarUsuarios();
  }

  function invalidarUsuarios() {
    ++solicitudUsuarios.current;
    usuariosDe.current = null;
    setRespuestaUsuarios(null);
    setCargandoUsuarios(false);
    setErrorUsuarios(null);
    setSeleccion(new Set());
  }

  function reiniciarTrabajo() {
    setPendientes([]);
    invalidarUsuarios();
    setBusqueda("");
    setTipoId("");
    setEnlace("");
    setMensajeTablero(null);
    setMensajeLista(null);
    setVistaPrevia(null);
    setResultado(null);
  }

  /**
   * Llama a database/check. `reiniciar` limpia la lista de tableros, la selección y los usuarios;
   * `destino` es el paso al que se va si la base no bloquea.
   */
  async function probarConexion(opciones: { reiniciar: boolean; destino?: Paso; conservarMensaje?: boolean }) {
    // Una revisión en curso nunca habilita pasos con el catálogo de la anterior.
    setCheck(null);
    setPaso(1);
    setConfirmando(false);
    if (opciones.reiniciar) reiniciarTrabajo();
    else invalidarUsuarios();
    const problema = validateDatabase(database);
    if (problema) {
      setMensajeConexion({ tipo: "error", texto: problema });
      setPaso(1);
      return;
    }
    setProbando(true);
    if (!opciones.conservarMensaje) setMensajeGeneral(null);
    setMensajeConexion(null);
    try {
      const respuesta = await tablerosBiApi.checkDatabase(databasePayload(database));
      setCheck(respuesta);
      setCheckId((id) => id + 1);
      if (respuesta.blocking) setPaso(1);
      else if (opciones.destino) setPaso(opciones.destino);
    } catch (error) {
      setCheck(null);
      setMensajeConexion({ tipo: "error", texto: messageOf(error) });
      setPaso(1);
    } finally {
      setProbando(false);
    }
  }

  // ------------------------------------------------------------ Paso 2
  function revisarEnlace(): string | null {
    const revision = normalizeDashboardUrl(enlace);
    if (revision.error) {
      setMensajeTablero({ tipo: "error", texto: revision.error });
      return null;
    }
    return revision.url;
  }

  function abrirVistaPrevia() {
    const url = revisarEnlace();
    if (!url) { setVistaPrevia(null); return; }
    setMensajeTablero(null);
    setVistaPrevia(url);
  }

  async function verificarEnlace() {
    const url = revisarEnlace();
    if (!url) return;
    setVerificando(true);
    setMensajeTablero(null);
    try {
      const respuesta = await tablerosBiApi.checkLink(url);
      if (respuesta.formatOk && respuesta.reachable === true) {
        setMensajeTablero({ tipo: "exito", texto: respuesta.reportName ? `Enlace válido: ${respuesta.reportName}` : "Enlace válido." });
      } else {
        setMensajeTablero({
          tipo: respuesta.formatOk ? "info" : "error",
          texto: respuesta.message ?? "No se pudo verificar el enlace con Power BI. Revise la vista previa.",
        });
      }
    } catch (error) {
      setMensajeTablero({ tipo: "error", texto: messageOf(error) });
    } finally {
      setVerificando(false);
    }
  }

  function agregarTablero() {
    setMensajeLista(null);
    if (!check?.fingerprint || check.blocking || probando) return;
    const tipo = tipos.find((t) => String(t.id) === tipoId);
    if (!tipo) { setMensajeTablero({ tipo: "error", texto: MSG.seleccioneTipo }); return; }
    if (!tipo.available) {
      setMensajeTablero({ tipo: "error", texto: `El tipo ${tipo.jsonType} no está disponible en esta base.` });
      return;
    }
    if (pendientes.some((p) => p.typeId === tipo.id || mismoTipo(p.jsonType, tipo.jsonType))) {
      setMensajeTablero({ tipo: "error", texto: `Ya agregó un tablero ${tipo.jsonType}. Quítelo de la lista si quiere cambiarlo.` });
      return;
    }
    const url = revisarEnlace();
    if (!url) return;
    setPendientes((actual) => [...actual, { typeId: tipo.id, name: tipo.name, jsonType: tipo.jsonType, menuCode: tipo.menuCode, url, fingerprint: check.fingerprint }]);
    setMensajeTablero(yaEnLaBase(tipo.jsonType)
      ? { tipo: "info", texto: `La base ya tiene un tablero ${tipo.jsonType}: se le cambiará solo el enlace. Los demás tableros no se tocan.` }
      : null);
    setTipoId("");
    setEnlace("");
    setVistaPrevia(null);
  }

  function quitarTablero(typeId: number) {
    setPendientes((actual) => actual.filter((p) => p.typeId !== typeId));
    setMensajeTablero(null);
  }

  function continuarATableros() {
    if (!conexionLista) return;
    setMensajeGeneral(null);
    setPaso(2);
  }

  function continuarAUsuarios() {
    if (pendientes.length === 0) { setMensajeLista(MSG.agregueUno); return; }
    setMensajeLista(null);
    setMensajeGeneral(null);
    setVistaPrevia(null);
    setPaso(3);
    if (usuariosDe.current !== checkId) void cargarUsuarios();
  }

  // ------------------------------------------------------------ Paso 3
  async function cargarUsuarios() {
    if (!check?.fingerprint || check.blocking || probando) return;
    // La secuencia se invalida de forma síncrona al cambiar de conexión o iniciar otra revisión.
    const solicitud = ++solicitudUsuarios.current;
    usuariosDe.current = checkId;
    setRespuestaUsuarios(null);
    setCargandoUsuarios(true);
    setErrorUsuarios(null);
    try {
      const respuesta = await tablerosBiApi.users(databasePayload(database));
      if (solicitudUsuarios.current !== solicitud) return;
      setRespuestaUsuarios({ checkId, data: respuesta });
      // Solo quedan marcados los que siguen en la lista.
      const ids = new Set(respuesta.users.map((u) => u.id));
      setSeleccion((actual) => new Set([...actual].filter((id) => ids.has(id))));
    } catch (error) {
      if (solicitudUsuarios.current !== solicitud) return;
      usuariosDe.current = null;
      setErrorUsuarios(messageOf(error));
    } finally {
      if (solicitudUsuarios.current === solicitud) setCargandoUsuarios(false);
    }
  }

  const usuarios = check?.fingerprint && respuestaUsuarios?.checkId === checkId ? respuestaUsuarios.data : null;
  const listaUsuarios = usuarios?.users ?? [];
  const idsUsuarios = useMemo(() => new Set(usuarios?.users.map((u) => u.id)), [usuarios]);
  const seleccionUsuariosVigente = seleccion.size === 0 || (usuarios !== null
    && [...seleccion].every((id) => idsUsuarios.has(id)));
  const indiceBusqueda = useMemo(() => new Map(listaUsuarios.map((u) => [u.id, textoBusqueda(u)])), [listaUsuarios]);
  const visibles = useMemo(() => {
    const terminos = sinTildes(busqueda).split(/\s+/).filter(Boolean);
    if (terminos.length === 0) return listaUsuarios;
    return listaUsuarios.filter((u) => {
      const texto = indiceBusqueda.get(u.id) ?? "";
      return terminos.every((t) => texto.includes(t) || texto.includes(t.replace(/[.-]/g, "")));
    });
  }, [busqueda, listaUsuarios, indiceBusqueda]);
  const todosVisiblesMarcados = visibles.length > 0 && visibles.every((u) => seleccion.has(u.id));

  function alternarUsuario(id: number) {
    if (!idsUsuarios.has(id)) return;
    setSeleccion((actual) => {
      const nueva = new Set(actual);
      if (nueva.has(id)) nueva.delete(id); else nueva.add(id);
      return nueva;
    });
  }

  function alternarVisibles() {
    if (!usuarios) return;
    setSeleccion((actual) => {
      const nueva = new Set(actual);
      if (todosVisiblesMarcados) visibles.forEach((u) => nueva.delete(u.id));
      else visibles.forEach((u) => nueva.add(u.id));
      return nueva;
    });
  }

  // ------------------------------------------------------------ Paso 4
  const codigosMenu = useMemo(() => [...new Set(pendientes.map((p) => p.menuCode))], [pendientes]);
  const orden = useMemo(
    () => ordenEsperado((check?.dashboards ?? []).map((d) => d.tipo), pendientes.map((p) => p.jsonType), tipos.map((t) => t.jsonType)),
    [check, pendientes, tipos],
  );
  const resumenPermisos = seleccion.size > 0
    ? `${seleccion.size} usuarios → ${[...BI_LIMITS.containerMenuCodes, codigosMenu.join(", ")].join(" › ")}`
    : MSG.sinUsuarios;
  const seleccionVigente = Boolean(check?.fingerprint && pendientes.length > 0
    && pendientes.every((p) => p.fingerprint === check.fingerprint));

  async function aplicar() {
    if (!check || !canApply || !seleccionVigente || !seleccionUsuariosVigente || check.blocking || probando || aplicando) return;
    setAplicando(true);
    setMensajeGeneral(null);
    try {
      const respuesta = await tablerosBiApi.apply({
        database: databasePayload(database),
        dashboards: pendientes.map((p) => ({ typeId: p.typeId, url: p.url })),
        userIds: [...seleccion],
        confirmationToken: check.fingerprint,
      });
      setConfirmando(false);
      setResultado(respuesta);
      avisar(respuesta.auditRecorded ? "exito" : "info", `Listo. ${respuesta.dashboards.length} tablero(s) escritos y ${respuesta.permissionsInserted} permiso(s) nuevos.`);
    } catch (error) {
      setConfirmando(false);
      const apiError = error as ApiError;
      const datos = (apiError.data ?? {}) as Partial<BiErrorBody>;
      const texto = messageOf(error);
      if (apiError.status === 409 && datos.stale) {
        setMensajeGeneral({ tipo: "error", texto: `${texto} Seleccione de nuevo los tableros y los usuarios antes de aplicar.` });
        await probarConexion({ reiniciar: true, destino: 2, conservarMensaje: true });
      } else if (apiError.status === 409 && Array.isArray(datos.invalidUserIds)) {
        const invalidos = new Set(datos.invalidUserIds);
        setSeleccion((actual) => new Set([...actual].filter((id) => !invalidos.has(id))));
        setPaso(3);
        setMensajeGeneral({ tipo: "error", texto });
        void cargarUsuarios();
      } else if (datos.databaseChanged === "unknown") {
        setMensajeGeneral({ tipo: "error", texto: datos.error || MSG.commitIncierto });
      } else {
        setMensajeGeneral({ tipo: "error", texto });
      }
    } finally {
      setAplicando(false);
    }
  }

  function terminar() {
    reiniciarTrabajo();
    setCheck(null);
    setMensajeGeneral(null);
    setPaso(1);
  }

  function configurarOtro() {
    setMensajeGeneral(null);
    void probarConexion({ reiniciar: true, destino: 2 });
  }

  function irA(destino: Paso) {
    if (destino === 1) invalidarUsuarios();
    if (destino === 4 && !seleccionUsuariosVigente) return;
    setMensajeGeneral(null);
    setVistaPrevia(null);
    setPaso(destino);
  }

  // ------------------------------------------------------------ Render
  const franja = paso > 1 && check ? (
    <div className="tbi-conexion">
      <PlugZap size={16} className="tbi-conexion-icono" aria-hidden="true" />
      <span className="valor-tecnico" style={{ width: "auto", fontSize: 13 }}>{database.server.trim()}</span>
      <span>Base: <strong>{check.databaseName}</strong></span>
      <span className="tbi-conexion-espacio" />
      <button type="button" onClick={() => irA(1)} disabled={aplicando || probando}>Cambiar conexión</button>
    </div>
  ) : null;

  const chipsPendientes = (conAccion: boolean) => (
    <div className="chips">
      {pendientes.map((p) => (
        <span key={p.typeId} className="chip">
          <span>{conAccion ? `${p.jsonType} · ${etiquetaAccion(p.jsonType)}` : p.jsonType}</span>
          {conAccion ? (
            <button type="button" aria-label={`Quitar ${p.jsonType}`} title="Quitar" onClick={() => quitarTablero(p.typeId)}>
              <X size={14} aria-hidden="true" /> Quitar
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );

  const listaResumenTableros = (
    <ul>
      {pendientes.map((p) => (
        <li key={p.typeId}>{p.jsonType} ({p.name}): {etiquetaAccion(p.jsonType)}</li>
      ))}
    </ul>
  );

  return (
    <div>
      <AvisoFlotante aviso={aviso} onCerrar={cerrarAviso} />
      <div className="tarjeta">
        <p className="tbi-miga">Implementación › Tableros BI</p>
        <div className="encabezado-pagina">
          <h1 className="tbi-titulo"><ChartColumn size={22} aria-hidden="true" />Tableros BI</h1>
        </div>

        <ol className="tbi-pasos" aria-label="Pasos">
          {PASOS.map((p) => (
            <li
              key={p.numero}
              className={`tbi-paso ${p.numero === paso ? "tbi-paso-actual" : p.numero < paso ? "tbi-paso-hecho" : ""}`.trim()}
              aria-current={p.numero === paso ? "step" : undefined}
            >
              <span className="tbi-paso-numero" aria-hidden="true">
                {p.numero < paso ? <Check size={14} /> : p.numero}
              </span>
              <span>{p.nombre}</span>
            </li>
          ))}
        </ol>

        {franja}
        {mensajeGeneral ? <div role="alert"><Alerta tipo={mensajeGeneral.tipo}>{mensajeGeneral.texto}</Alerta></div> : null}

        {paso === 1 ? (
          <section aria-label="Conexión">
            <div className="tbi-grid">
              <div>
                <label htmlFor="tbi-servidor">Servidor y puerto<span className="tbi-requerido" aria-hidden="true">*</span></label>
                <input id="tbi-servidor" className="valor-tecnico" value={database.server} onChange={(e) => cambiarCampo("server", e.target.value)} placeholder="servidor.dominio.com,54103" autoComplete="off" spellCheck={false} required aria-required="true" disabled={probando} />
              </div>
              <div>
                <label htmlFor="tbi-base">Base de datos<span className="tbi-requerido" aria-hidden="true">*</span></label>
                <input id="tbi-base" className="valor-tecnico" value={database.databaseName} onChange={(e) => cambiarCampo("databaseName", e.target.value)} placeholder="NOMBRE-DB" autoComplete="off" spellCheck={false} required aria-required="true" disabled={probando} />
              </div>
              <div>
                <label htmlFor="tbi-usuario">Usuario SQL<span className="tbi-requerido" aria-hidden="true">*</span></label>
                <input id="tbi-usuario" className="valor-tecnico" value={database.username} onChange={(e) => cambiarCampo("username", e.target.value)} autoComplete="off" spellCheck={false} required aria-required="true" disabled={probando} />
              </div>
              <div>
                <label htmlFor="tbi-clave">Contraseña<span className="tbi-requerido" aria-hidden="true">*</span></label>
                <input id="tbi-clave" type="password" value={database.password} onChange={(e) => cambiarCampo("password", e.target.value)} autoComplete="new-password" required aria-required="true" disabled={probando} />
              </div>
            </div>

            {mensajeConexion ? <div role="alert"><Alerta tipo={mensajeConexion.tipo}>{mensajeConexion.texto}</Alerta></div> : null}

            {check ? (
              <>
                <ul className="tbi-chequeos" aria-label="Resultado de la prueba de conexión">
                  {check.checks.map((c) => (
                    <li key={c.key}>
                      <IconoChequeo status={c.status} />
                      <span className="sr-only">{ESTADO_CHEQUEO[c.status] ?? c.status}: </span>
                      <span>{c.message}</span>
                    </li>
                  ))}
                </ul>
                <div role="status">
                  {check.blocking
                    ? <Alerta tipo="error">{MSG.bloqueo}</Alerta>
                    : <Alerta tipo="exito">{MSG.listo}</Alerta>}
                </div>
              </>
            ) : null}

            <div className="tbi-pie">
              <span className="tbi-nota"><Lock size={14} aria-hidden="true" />Conexión cifrada. La contraseña no se guarda: solo se usa mientras esta pantalla esté abierta.</span>
              <button type="button" onClick={() => void probarConexion({ reiniciar: true })} disabled={probando || !camposLlenos}>
                <Plug size={16} aria-hidden="true" />{probando ? "Probando..." : "Probar conexión"}
              </button>
              {conexionLista ? (
                <button type="button" className="primario" onClick={continuarATableros} disabled={probando}>
                  Continuar<ArrowRight size={16} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </section>
        ) : null}

        {paso === 2 && check ? (
          <section aria-label="Tableros">
            <h2 className="tbi-seccion-titulo">Tableros que ya tiene esta base</h2>
            {check.dashboards.length === 0 ? (
              <p className="tbi-vacio">{MSG.sinTableros}</p>
            ) : (
              <div>
                {check.dashboards.map((d) => (
                  <div key={`${d.id}-${d.tipo}`} className="tbi-actual">
                    <span className="tbi-etiqueta">{d.tipo}</span>
                    <span className="tbi-actual-url" title={d.url}>{d.url}</span>
                  </div>
                ))}
              </div>
            )}

            <h2 className="tbi-seccion-titulo">Agregar o cambiar un tablero</h2>
            <div className="tbi-agregar">
              <div>
                <label htmlFor="tbi-tipo">Tipo de tablero<span className="tbi-requerido" aria-hidden="true">*</span></label>
                <select id="tbi-tipo" value={tipoId} onChange={(e) => { setTipoId(e.target.value); setMensajeTablero(null); }}>
                  <option value="">Seleccione…</option>
                  {tipos.map((t) => (
                    <option key={t.id} value={String(t.id)} disabled={!t.available}>
                      {t.available ? t.name : `${t.name} ${MSG.noDisponible}`}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="tbi-enlace">Enlace para insertar (embed)<span className="tbi-requerido" aria-hidden="true">*</span></label>
                <input id="tbi-enlace" className="valor-tecnico" value={enlace} onChange={(e) => { setEnlace(e.target.value); setMensajeTablero(null); }} placeholder="https://app.powerbi.com/view?r=..." autoComplete="off" spellCheck={false} maxLength={BI_LIMITS.maxUrlLength * 2} />
              </div>
            </div>
            <div className="tbi-agregar-acciones">
              <button type="button" onClick={abrirVistaPrevia}><Eye size={16} aria-hidden="true" />Vista previa</button>
              <button type="button" onClick={() => void verificarEnlace()} disabled={verificando}>
                <ShieldCheck size={16} aria-hidden="true" />{verificando ? "Verificando..." : "Verificar enlace"}
              </button>
              <button type="button" onClick={agregarTablero}><Plus size={16} aria-hidden="true" />Agregar</button>
            </div>
            <div aria-live="polite">
              {mensajeTablero ? <Alerta tipo={mensajeTablero.tipo}>{mensajeTablero.texto}</Alerta> : null}
            </div>

            {vistaPrevia ? (
              <div className="tbi-vista-previa">
                <div className="tbi-vista-previa-encabezado">
                  <span>Vista previa: revise que se vea el tablero correcto.</span>
                  <button type="button" onClick={() => setVistaPrevia(null)}>Cerrar vista previa</button>
                </div>
                <iframe
                  title="Vista previa del tablero"
                  src={vistaPrevia}
                  sandbox="allow-scripts allow-same-origin allow-popups"
                  referrerPolicy="no-referrer"
                  allowFullScreen
                />
              </div>
            ) : null}

            <h2 className="tbi-seccion-titulo">Por escribir en la base</h2>
            {pendientes.length === 0 ? <p className="tbi-vacio">Todavía no ha agregado tableros.</p> : chipsPendientes(true)}
            {mensajeLista ? <div role="alert"><Alerta tipo="error">{mensajeLista}</Alerta></div> : null}

            <div className="tbi-pie">
              <button type="button" onClick={() => irA(1)}><ArrowLeft size={16} aria-hidden="true" />Atrás</button>
              <button type="button" className="primario" onClick={continuarAUsuarios}>Continuar<ArrowRight size={16} aria-hidden="true" /></button>
            </div>
          </section>
        ) : null}

        {paso === 3 && check ? (
          <section aria-label="Usuarios">
            <h2 className="tbi-seccion-titulo">¿Qué usuarios tendrán acceso?</h2>
            <p className="texto-ayuda" style={{ fontStyle: "normal" }}>Los que marque tendrán acceso a todos los tableros que agregó en el paso anterior:</p>
            {chipsPendientes(false)}

            <div className="tbi-busqueda" style={{ marginTop: 12 }}>
              <label htmlFor="tbi-buscar" className="sr-only">Buscar usuarios</label>
              <input id="tbi-buscar" type="search" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Buscar por nombre, NIT / cédula o correo" autoComplete="off" />
              <span className="chip tbi-contador" aria-live="polite">{`${seleccion.size} seleccionados`}</span>
            </div>
            {usuarios?.truncated ? <Alerta tipo="info">{MSG.truncado}</Alerta> : null}
            {errorUsuarios ? (
              <div role="alert">
                <Alerta tipo="error">{errorUsuarios}</Alerta>
                <button type="button" onClick={() => void cargarUsuarios()}>Volver a cargar usuarios</button>
              </div>
            ) : null}
            {cargandoUsuarios && !usuarios ? <p role="status">Cargando usuarios...</p> : null}

            <div className="tbi-tabla-usuarios">
              <table aria-label="Usuarios de la compañía">
                <thead>
                  <tr>
                    <th className="tbi-col-casilla">
                      <input type="checkbox" className="tbi-casilla" aria-label="Seleccionar todos" title="Seleccionar todos los que se ven" checked={todosVisiblesMarcados} onChange={alternarVisibles} disabled={visibles.length === 0} />
                    </th>
                    <th>Nombre completo</th>
                    <th>NIT / cédula</th>
                    <th>Correo</th>
                  </tr>
                </thead>
                <tbody>
                  {visibles.map((u) => (
                    <tr key={u.id}>
                      <td><input type="checkbox" className="tbi-casilla" aria-label={`Seleccionar ${u.name}`} checked={seleccion.has(u.id)} onChange={() => alternarUsuario(u.id)} /></td>
                      <td>{u.name}</td>
                      <td>{u.nit}</td>
                      <td>{u.email}</td>
                    </tr>
                  ))}
                  {usuarios && visibles.length === 0 ? (
                    <tr><td colSpan={4} className="tbi-vacio">{listaUsuarios.length === 0 ? "Esta base no tiene usuarios activos con correo." : "Ningún usuario coincide con la búsqueda."}</td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <p className="texto-ayuda" style={{ fontStyle: "normal" }}>{MSG.notaUsuarios}</p>

            <div className="tbi-pie">
              <button type="button" onClick={() => irA(2)}><ArrowLeft size={16} aria-hidden="true" />Atrás</button>
              <button type="button" className="primario" onClick={() => irA(4)} disabled={(cargandoUsuarios && !usuarios) || !seleccionUsuariosVigente}>Continuar<ArrowRight size={16} aria-hidden="true" /></button>
            </div>
          </section>
        ) : null}

        {paso === 4 && check ? (
          <section aria-label="Confirmar">
            <h2 className="tbi-seccion-titulo">Revise antes de aplicar</h2>
            {resultado ? (
              <div>
                <div role="status">
                  <Alerta tipo="exito">{`Listo. ${resultado.dashboards.length} tablero(s) escritos y ${resultado.permissionsInserted} permiso(s) nuevos.`}</Alerta>
                </div>
                {!resultado.auditRecorded ? <div role="alert"><Alerta tipo="info">{MSG.auditoria}</Alerta></div> : null}
                <ul className="tbi-resumen">
                  {resultado.dashboards.map((d) => (
                    <li key={d.tipo}>{d.tipo}: {d.action === "replaced" ? "Reemplaza el enlace actual" : "Nuevo"}</li>
                  ))}
                  <li>Orden final: {resultado.orderAfter.join(" › ")}</li>
                </ul>
                <div className="tbi-pie">
                  <button type="button" onClick={terminar}>Terminar</button>
                  <button type="button" className="primario" onClick={configurarOtro} disabled={probando}>
                    {probando ? "Probando..." : "Configurar otro tablero con la misma conexión"}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <ul className="tbi-resumen">
                  <li><strong>Base:</strong> {check.databaseName}</li>
                  <li><strong>Tableros:</strong>{listaResumenTableros}</li>
                  <li><strong>Orden final esperado:</strong> {orden.join(" › ")}</li>
                  <li><strong>Permisos:</strong> {resumenPermisos}</li>
                </ul>
                {!canApply ? <Alerta tipo="info">{MSG.sinPermiso}</Alerta> : null}
                <div className="tbi-pie">
                  <button type="button" onClick={() => irA(3)} disabled={aplicando}><ArrowLeft size={16} aria-hidden="true" />Atrás</button>
                  <button
                    type="button"
                    className="primario"
                    onClick={() => setConfirmando(true)}
                    disabled={!canApply || aplicando || probando || !seleccionVigente || !seleccionUsuariosVigente || check.blocking}
                    title={canApply ? undefined : MSG.sinPermiso}
                  >
                    <DatabaseZap size={16} aria-hidden="true" />Aplicar en la base
                  </button>
                </div>
              </>
            )}
          </section>
        ) : null}
      </div>

      {confirmando && check ? (
        <DialogoConfirmarAplicar
          titulo="¿Escribir en la base de datos?"
          textoConfirmar="Sí, escribir en la base"
          ocupado={aplicando}
          onCancelar={() => setConfirmando(false)}
          onConfirmar={() => void aplicar()}
        >
          <p>Se escribirá en la base <strong>{check.databaseName}</strong>:</p>
          <ul className="tbi-resumen">
            <li><strong>Tableros:</strong>{listaResumenTableros}</li>
            <li><strong>Permisos:</strong> {resumenPermisos}</li>
          </ul>
        </DialogoConfirmarAplicar>
      ) : null}
    </div>
  );
}
