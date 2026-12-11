import React, { useState, useRef, useEffect } from 'react';
import { supabase } from '../../lib/supabase';

const BUCKET_EVIDENCIAS = 'evidencias_asesores';
const getDefaultDate = () => new Date().toISOString().slice(0, 10);
const createLocalId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

/**
 * Módulo de carga, galería y visor ampliado de fotografías del Formato de Empaque en CEDI.
 * Todas las fotografías quedan asociadas al asesor seleccionado (id_asesor) y al intento activo.
 */
const EvidenciasCediSection = ({
  asesor,
  intento = 1,
  evaluadorEmail = '',
  evidencias = [],
  onRefresh,
  onNotify,
  readOnly = false
}) => {
  const fileInputRef = useRef(null);
  const [archivosPendientes, setArchivosPendientes] = useState([]);
  const [isUploading, setIsUploading] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({ fecha_actividad: '', observaciones: '' });
  const [savingEdit, setSavingEdit] = useState(false);
  const [errorLocal, setErrorLocal] = useState('');

  // Estado del visor Lightbox
  const [visorItem, setVisorItem] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [rotacion, setRotacion] = useState(0);

  // Limpiar borradores pendientes y edición al cambiar de asesor
  useEffect(() => {
    setArchivosPendientes((prev) => {
      prev.forEach((p) => {
        if (p.preview) URL.revokeObjectURL(p.preview);
      });
      return [];
    });
    setEditingId(null);
    setEditForm({ fecha_actividad: '', observaciones: '' });
    setErrorLocal('');
  }, [asesor?.id]);

  if (!asesor) return null;

  const sanitizeFilename = (name) =>
    name.replace(/[^a-zA-Z0-9._-]/g, '_');

  const handleSelectFiles = (fileList) => {
    setErrorLocal('');
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    if (archivosPendientes.length + files.length > 10) {
      setErrorLocal('Máximo 10 archivos por lote de carga.');
      return;
    }

    const defaultFecha = getDefaultDate();
    const mapped = files.map((file) => ({
      localId: createLocalId(),
      file,
      nombre: file.name,
      tamano: `${(file.size / 1024).toFixed(1)} KB`,
      esImagen: file.type.startsWith('image/'),
      preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
      fechaActividad: defaultFecha,
      observacion: ''
    }));

    setArchivosPendientes((prev) => [...prev, ...mapped]);
  };

  const handleUpdatePendingField = (localId, field, value) => {
    setArchivosPendientes((prev) =>
      prev.map((item) => (item.localId === localId ? { ...item, [field]: value } : item))
    );
  };

  const handleRemovePending = (localId) => {
    setArchivosPendientes((prev) => {
      const target = prev.find((item) => item.localId === localId);
      if (target?.preview) URL.revokeObjectURL(target.preview);
      return prev.filter((item) => item.localId !== localId);
    });
  };

  const handleUploadAndAssociate = async () => {
    if (archivosPendientes.length === 0 || !asesor?.id) return;
    setIsUploading(true);
    setErrorLocal('');

    const uploadedPaths = [];
    try {
      const registrosInsertar = [];

      for (let idx = 0; idx < archivosPendientes.length; idx++) {
        const item = archivosPendientes[idx];
        const timestamp = Date.now();
        const cleanName = sanitizeFilename(item.nombre);
        const storagePath = `formato_cedi/${asesor.id}/intento_${intento}_${timestamp}_${idx}_${cleanName}`;

        const { error: uploadError } = await supabase.storage
          .from(BUCKET_EVIDENCIAS)
          .upload(storagePath, item.file, { upsert: true });

        if (uploadError) throw uploadError;
        uploadedPaths.push(storagePath);

        const { data: urlData } = supabase.storage
          .from(BUCKET_EVIDENCIAS)
          .getPublicUrl(storagePath);

        registrosInsertar.push({
          id_asesor: asesor.id,
          intento: intento || 1,
          foto_url: urlData.publicUrl,
          storage_path: storagePath,
          nombre_archivo: item.nombre,
          tipo_archivo: item.esImagen ? 'imagen' : 'pdf',
          fecha_actividad: item.fechaActividad || getDefaultDate(),
          observaciones: item.observacion.trim() || null,
          cargado_por: evaluadorEmail || 'evaluador'
        });
      }

      const { error: insertError } = await supabase
        .schema('portal_afv')
        .from('evidencias_cedi')
        .insert(registrosInsertar);

      if (insertError) throw insertError;

      archivosPendientes.forEach((p) => {
        if (p.preview) URL.revokeObjectURL(p.preview);
      });
      setArchivosPendientes([]);
      if (onNotify) {
        onNotify(`✅ ${registrosInsertar.length} evidencia(s) de CEDI asociadas a ${asesor.nombre}.`);
      }
      if (onRefresh) await onRefresh(asesor.id);
    } catch (err) {
      if (uploadedPaths.length > 0) {
        try {
          await supabase.storage.from(BUCKET_EVIDENCIAS).remove(uploadedPaths);
        } catch (cleanupErr) {
          console.warn('No se pudieron limpiar archivos huérfanos en Storage:', cleanupErr);
        }
      }
      console.error('Error al subir evidencias CEDI:', err);
      const msg = err?.message || 'Error al guardar las fotografías en base de datos.';
      setErrorLocal(msg);
      if (onNotify) onNotify(`❌ Error al registrar evidencias CEDI: ${msg}`);
    } finally {
      setIsUploading(false);
    }
  };

  const startEditing = (ev) => {
    setErrorLocal('');
    setEditingId(ev.id);
    setEditForm({
      fecha_actividad: ev.fecha_actividad || (ev.created_at ? ev.created_at.slice(0, 10) : getDefaultDate()),
      observaciones: ev.observaciones || ''
    });
  };

  const cancelEditing = () => {
    setEditingId(null);
    setEditForm({ fecha_actividad: '', observaciones: '' });
  };

  const handleSaveEdit = async (evId) => {
    if (!asesor?.id || !evId) return;
    setSavingEdit(true);
    setErrorLocal('');
    try {
      const payload = {
        fecha_actividad: editForm.fecha_actividad || getDefaultDate(),
        observaciones: editForm.observaciones.trim() || null
      };

      const { data, error } = await supabase
        .schema('portal_afv')
        .from('evidencias_cedi')
        .update(payload)
        .eq('id', evId)
        .eq('id_asesor', asesor.id)
        .select('id');

      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error('No se pudo actualizar el registro (verifique políticas UPDATE/RLS en portal_afv.evidencias_cedi).');
      }

      setEditingId(null);
      if (onNotify) onNotify('✅ Evidencia CEDI actualizada.');
      if (onRefresh) await onRefresh(asesor.id);
    } catch (err) {
      console.error('Error al actualizar evidencia CEDI:', err);
      const msg = err?.message || 'No se pudo actualizar la evidencia.';
      setErrorLocal(msg);
      if (onNotify) onNotify(`❌ Error al actualizar evidencia CEDI: ${msg}`);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (ev) => {
    if (!window.confirm(`¿Eliminar la evidencia "${ev.nombre_archivo || 'CEDI'}" del expediente de ${asesor.nombre}?`)) {
      return;
    }
    setDeletingId(ev.id);
    setErrorLocal('');

    try {
      if (ev.storage_path) {
        await supabase.storage.from(BUCKET_EVIDENCIAS).remove([ev.storage_path]);
      }
      const { error } = await supabase
        .schema('portal_afv')
        .from('evidencias_cedi')
        .delete()
        .eq('id', ev.id);

      if (error) throw error;
      if (editingId === ev.id) cancelEditing();
      if (onNotify) onNotify('Evidencia CEDI eliminada correctamente.');
      if (onRefresh) await onRefresh(asesor.id);
    } catch (err) {
      console.error('Error al eliminar evidencia CEDI:', err);
      setErrorLocal(err?.message || 'No se pudo eliminar la evidencia.');
    } finally {
      setDeletingId(null);
    }
  };

  const openLightbox = (item) => {
    setVisorItem(item);
    setZoom(1);
    setRotacion(0);
  };

  return (
    <div className="bg-white rounded-[2.5rem] p-8 border border-slate-200 shadow-sm">
      {/* Encabezado contextual */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6 border-b border-slate-100 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <svg className="w-5 h-5 text-slate-700 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            <h3 className="text-xs font-black uppercase text-slate-800 tracking-wide">
              Formato Práctico en Centro de Distribución (CEDI)
            </h3>
            {evidencias.length > 0 && (
              <span className="bg-slate-900 text-white px-2.5 py-0.5 rounded-full text-[9px] font-black">
                {evidencias.length}
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            Respaldo fotográfico del levantamiento de códigos de producto, empaque de proveedor y empaque comercial realizado por{' '}
            <strong className="text-slate-800">{asesor.nombre}</strong>
            {intento ? ` (Intento #${intento})` : ''}.
          </p>
        </div>
      </div>

      {/* Formulario de carga (solo modo evaluador) */}
      {!readOnly && (
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 mb-6 space-y-4">
          <div
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleSelectFiles(e.dataTransfer.files);
            }}
            className="border-2 border-dashed border-slate-300 hover:border-slate-500 bg-white rounded-2xl p-5 text-center cursor-pointer transition-all group"
          >
            <svg className="w-8 h-8 text-slate-300 group-hover:text-slate-600 mx-auto transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            <p className="text-xs font-bold text-slate-600 mt-2">
              Haz clic o arrastra aquí las fotografías del formato CEDI
            </p>
            <p className="text-[10px] text-slate-400 mt-0.5">
              Formatos aceptados: JPG, PNG, WEBP o PDF (hasta 10 archivos por carga — podrás asignar fecha y observación a cada foto)
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                handleSelectFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>

          {archivosPendientes.length > 0 && (
            <div className="space-y-3 pt-1">
              <p className="text-[10px] font-black uppercase text-slate-600 tracking-wider">
                Archivos seleccionados ({archivosPendientes.length}) — asigna fecha y observación por cada foto para {asesor.nombre}:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {archivosPendientes.map((item) => (
                  <div key={item.localId} className="relative group bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs flex flex-col">
                    {item.preview ? (
                      <img src={item.preview} alt={item.nombre} className="w-full h-32 object-cover bg-slate-100" />
                    ) : (
                      <div className="w-full h-32 flex items-center justify-center bg-slate-100 text-slate-600 text-xs font-black">
                        PDF
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => handleRemovePending(item.localId)}
                      disabled={isUploading}
                      className="absolute top-1.5 right-1.5 w-6 h-6 bg-white/95 hover:bg-red-50 border border-slate-200 rounded-full text-slate-500 hover:text-red-600 flex items-center justify-center text-xs shadow-xs disabled:opacity-50"
                      title="Quitar de la lista"
                    >
                      ✕
                    </button>

                    <div className="p-3 space-y-2.5 flex-1 flex flex-col justify-between">
                      <div>
                        <p className="text-[10px] font-mono text-slate-700 truncate" title={item.nombre}>
                          {item.nombre}
                        </p>
                        <p className="text-[9px] text-slate-400">{item.tamano}</p>
                      </div>

                      <div>
                        <label className="text-[9px] font-black uppercase text-slate-500 block mb-1 tracking-wider">
                          Fecha de Actividad
                        </label>
                        <input
                          type="date"
                          value={item.fechaActividad}
                          onChange={(e) => handleUpdatePendingField(item.localId, 'fechaActividad', e.target.value)}
                          disabled={isUploading}
                          className="w-full h-9 px-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 outline-none focus:bg-white focus:border-slate-500 disabled:opacity-60"
                        />
                      </div>

                      <div>
                        <label className="text-[9px] font-black uppercase text-slate-500 block mb-1 tracking-wider">
                          Observación de esta foto
                        </label>
                        <textarea
                          rows={2}
                          value={item.observacion}
                          onChange={(e) => handleUpdatePendingField(item.localId, 'observacion', e.target.value)}
                          disabled={isUploading}
                          placeholder="Ej: Código SKU, empaque máster o detalle observado en esta foto..."
                          className="w-full p-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 outline-none focus:bg-white focus:border-slate-500 resize-none disabled:opacity-60"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleUploadAndAssociate}
                  disabled={isUploading}
                  className="px-6 py-2.5 bg-slate-900 hover:bg-black text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all disabled:opacity-50"
                >
                  {isUploading ? 'Guardando fotografías...' : `Guardar y Asociar ${archivosPendientes.length} Foto(s)`}
                </button>
              </div>
            </div>
          )}

          {errorLocal && (
            <div className="bg-red-50 border border-red-200 text-red-700 text-[11px] font-semibold px-3 py-2 rounded-xl">
              {errorLocal}
            </div>
          )}
        </div>
      )}

      {/* Galería de fotografías ya asociadas al asesor */}
      {evidencias.length === 0 ? (
        <div className="py-10 border-2 border-dashed border-slate-100 rounded-3xl text-center">
          <p className="text-[10px] font-black text-slate-300 uppercase tracking-widest">
            Sin fotografías del formato CEDI registradas para este asesor
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {evidencias.map((ev) => {
            const esPdf = ev.tipo_archivo === 'pdf' || ev.nombre_archivo?.toLowerCase().endsWith('.pdf');
            return (
              <div
                key={ev.id}
                className="bg-slate-50 border border-slate-200 rounded-2xl overflow-hidden flex flex-col justify-between shadow-xs hover:border-slate-300 transition-all"
              >
                <div
                  onClick={() => (esPdf ? window.open(ev.foto_url, '_blank') : openLightbox(ev))}
                  className="relative h-44 bg-slate-100 cursor-pointer group overflow-hidden"
                >
                  {esPdf ? (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-slate-500">
                      <svg className="w-10 h-10" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                      </svg>
                      <span className="text-[10px] font-black uppercase tracking-wider">Documento PDF</span>
                    </div>
                  ) : (
                    <img
                      src={ev.foto_url}
                      alt={ev.nombre_archivo || 'Formato CEDI'}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  )}
                  <div className="absolute inset-0 bg-slate-900/0 group-hover:bg-slate-900/30 transition-colors flex items-center justify-center">
                    <span className="opacity-0 group-hover:opacity-100 bg-white/95 text-slate-900 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider shadow-sm transition-opacity">
                      {esPdf ? 'Abrir PDF' : 'Ampliar / Inspeccionar'}
                    </span>
                  </div>
                </div>

                <div className="p-3.5 space-y-2">
                  {!readOnly && editingId === ev.id ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
                        <label className="text-[9px] font-black uppercase text-slate-500 tracking-wider">
                          Fecha
                        </label>
                        <span className="text-[9px] uppercase font-bold bg-white border border-slate-200 px-2 py-0.5 rounded-md text-slate-500">
                          Intento #{ev.intento || 1}
                        </span>
                      </div>
                      <input
                        type="date"
                        value={editForm.fecha_actividad}
                        onChange={(e) => setEditForm((prev) => ({ ...prev, fecha_actividad: e.target.value }))}
                        disabled={savingEdit}
                        className="w-full h-8 px-2.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 outline-none focus:border-slate-500"
                      />
                      <div>
                        <label className="text-[9px] font-black uppercase text-slate-500 block mb-1 tracking-wider">
                          Observación
                        </label>
                        <textarea
                          rows={2}
                          value={editForm.observaciones}
                          onChange={(e) => setEditForm((prev) => ({ ...prev, observaciones: e.target.value }))}
                          disabled={savingEdit}
                          placeholder="Observación de esta foto..."
                          className="w-full p-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 outline-none focus:border-slate-500 resize-none"
                        />
                      </div>
                      <div className="flex justify-end gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={cancelEditing}
                          disabled={savingEdit}
                          className="px-2.5 py-1 bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 rounded-lg text-[9px] font-bold uppercase transition-colors disabled:opacity-50"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(ev.id)}
                          disabled={savingEdit}
                          className="px-3 py-1 bg-slate-900 hover:bg-black text-white rounded-lg text-[9px] font-bold uppercase transition-colors disabled:opacity-50"
                        >
                          {savingEdit ? 'Guardando...' : 'Guardar'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
                        <span className="font-mono font-bold text-slate-700">
                          {ev.fecha_actividad || (ev.created_at ? ev.created_at.slice(0, 10) : '')}
                        </span>
                        <span className="text-[9px] uppercase font-bold bg-white border border-slate-200 px-2 py-0.5 rounded-md text-slate-500">
                          Intento #{ev.intento || 1}
                        </span>
                      </div>

                      {ev.observaciones && (
                        <p className="text-[11px] text-slate-700 leading-snug bg-white border border-slate-100 rounded-lg p-2">
                          {ev.observaciones}
                        </p>
                      )}
                    </>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70">
                    <span className="text-[9px] text-slate-400 font-mono truncate" title={ev.nombre_archivo}>
                      {ev.nombre_archivo || 'Formato CEDI'}
                    </span>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <a
                        href={ev.foto_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 bg-white border border-slate-200 hover:border-slate-400 text-slate-600 rounded-lg text-[9px] font-bold uppercase transition-colors"
                      >
                        Abrir
                      </a>
                      {!readOnly && editingId !== ev.id && (
                        <button
                          type="button"
                          onClick={() => startEditing(ev)}
                          disabled={deletingId === ev.id || savingEdit}
                          className="px-2.5 py-1 bg-white border border-slate-200 hover:border-slate-400 text-slate-700 rounded-lg text-[9px] font-bold uppercase transition-colors disabled:opacity-50"
                        >
                          Editar
                        </button>
                      )}
                      {!readOnly && (
                        <button
                          type="button"
                          onClick={() => handleDelete(ev)}
                          disabled={deletingId === ev.id || savingEdit}
                          className="px-2.5 py-1 bg-red-50 border border-red-100 hover:bg-red-100 text-red-600 rounded-lg text-[9px] font-bold uppercase transition-colors disabled:opacity-50"
                        >
                          {deletingId === ev.id ? '...' : 'Eliminar'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Visor Lightbox con Zoom y Rotación */}
      {visorItem && (
        <div
          className="fixed inset-0 z-[120] bg-slate-950/90 backdrop-blur-xs flex flex-col p-4 md:p-6"
          onClick={() => setVisorItem(null)}
        >
          <div
            className="flex flex-wrap items-center justify-between gap-3 bg-slate-900 border border-slate-800 rounded-2xl px-4 py-3 text-white mb-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0">
              <p className="text-xs font-black uppercase tracking-wider truncate">
                {asesor.nombre} — {visorItem.nombre_archivo || 'Formato CEDI'}
              </p>
              <p className="text-[10px] text-slate-400">
                Fecha: {visorItem.fecha_actividad || 'N/A'} {visorItem.observaciones ? `| ${visorItem.observaciones}` : ''}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-xs font-bold"
              >
                - Zoom
              </button>
              <span className="text-xs font-mono text-slate-300 w-12 text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-xs font-bold"
              >
                + Zoom
              </button>
              <button
                type="button"
                onClick={() => setRotacion((r) => (r + 90) % 360)}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-xs font-bold"
              >
                Rotar 90°
              </button>
              <a
                href={visorItem.foto_url}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-1.5 bg-sky-600 hover:bg-sky-500 rounded-lg text-xs font-bold"
              >
                Descargar
              </a>
              <button
                type="button"
                onClick={() => setVisorItem(null)}
                className="px-3 py-1.5 bg-red-600 hover:bg-red-500 rounded-lg text-xs font-bold"
              >
                Cerrar ✕
              </button>
            </div>
          </div>

          <div
            className="flex-1 overflow-auto flex items-center justify-center"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={visorItem.foto_url}
              alt={visorItem.nombre_archivo || 'Formato CEDI'}
              style={{
                transform: `scale(${zoom}) rotate(${rotacion}deg)`,
                transformOrigin: 'center center'
              }}
              className="max-h-full max-w-full object-contain rounded-lg transition-transform duration-200 shadow-2xl"
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default EvidenciasCediSection;
