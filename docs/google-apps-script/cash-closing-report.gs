/**
 * Proyecto: Bot Operativo - Reporte Cierre y Apertura de Cajas
 * Archivo: Code.gs
 *
 * Descripción:
 * Recibe las solicitudes POST del Bot Operativo cuando el cierre del día anterior
 * y la apertura del día actual en BusinessNET finalizaron y fueron validados.
 * Convierte el pantallazo Base64 a imagen inline (CID) dentro del cuerpo HTML
 * y lo envía desde la cuenta de Gmail autorizada hacia los destinatarios en Para (To).
 *
 * Propiedades del Script requeridas (Configuración del proyecto -> Propiedades de secuencias de comandos):
 *   - BOT_TOKEN: token secreto compartido con CASH_CLOSING_APPS_SCRIPT_TOKEN en el .env del Bot.
 */

var DEFAULT_RECIPIENTS = [
  'coordinadoressoporte@grupomultired.com.co',
  'tesoreria@grupomultired.com.co',
  'AUXILIARCONTABLE@gruposervired.com.co',
  'directortecnologia@gruposervired.com.co',
  'coordinadorcontable@grupomultired.com.co',
  'financiero@gruposervired.com.co',
  'auxiliarcontable@grupomultired.com.co',
  'tesoreria@gruposervired.com.co',
  'auxiliarcartera@grupomultired.com.co',
  'asistentecontabilidad2@gruposervired.com.co',
  'auxopcontableyumbo@gmail.com',
  'auxiliarcartera@gruposervired.com.co',
  'auxiliarcontable1@gruposervired.com.co',
  'auxiliarauditoria@gruposervired.com.co',
  'auditoria@gruposervired.com.co',
  'asistentecontabilidad@grupomultired.com.co',
  'coordinadorcontable@gruposervired.com.co'
];

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildHtmlBody(closeDateDisplay, openDateDisplay) {
  return (
    '<div style="font-family: Arial, Helvetica, sans-serif; font-size: 14px; color: #222222; line-height: 1.55;">' +
      '<p style="margin: 0 0 14px 0;">Buenos d&iacute;as,</p>' +
      '<p style="margin: 0 0 16px 0;">' +
        'Por medio del presente correo, me permito informar que se ha realizado exitosamente el cierre de caja correspondiente al d&iacute;a ' +
        escapeHtml(closeDateDisplay) +
        ', as&iacute; como la respectiva apertura de caja para el d&iacute;a ' +
        escapeHtml(openDateDisplay) + '.' +
      '</p>' +
      '<div style="margin: 0 0 18px 0;">' +
        '<img src="cid:businessnet_screenshot" alt="Cierre y apertura de cajas BusinessNET" style="max-width: 100%; height: auto; display: block;">' +
      '</div>' +
      '<p style="margin: 0 0 18px 0;">Agradezco de antemano la atenci&oacute;n prestada.</p>' +
      '<div style="font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 1.45;">' +
        '<p style="margin: 0 0 10px 0; color: #222222;">Cordialmente,</p>' +
        '<p style="margin: 0; font-weight: bold; color: #1b365d; font-size: 14px;">Brayan Mauricio Rojas Rodr&iacute;guez</p>' +
        '<p style="margin: 0 0 8px 0; color: #1f5fa8;">Analista de Implementaci&oacute;n</p>' +
        '<p style="margin: 0 0 6px 0; font-weight: bold; color: #1b365d;">GRUPO EMPRESARIAL SERVIRED S.A. / GRUPO EMPRESARIAL MULTIRED S.A.</p>' +
        '<p style="margin: 0; color: #555555;">PBX: (602) 5190869 Ext. 122</p>' +
        '<p style="margin: 0; color: #555555;">CEL: 3183663283</p>' +
        '<p style="margin: 0; color: #555555;">EMAIL: <a href="mailto:analistadesarrollo@grupomultired.com.co" style="color: #1155cc; text-decoration: underline;">analistadesarrollo@grupomultired.com.co</a></p>' +
      '</div>' +
    '</div>'
  );
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, error: 'Solicitud vacía.' });
    }

    var payload = JSON.parse(e.postData.contents);
    var expectedToken = PropertiesService.getScriptProperties().getProperty('BOT_TOKEN') || '';
    if (!expectedToken) {
      return jsonResponse({ ok: false, error: 'BOT_TOKEN no configurado en Propiedades del Script.' });
    }
    if (!payload.token || String(payload.token) !== String(expectedToken)) {
      return jsonResponse({ ok: false, error: 'Token inválido o no autorizado.' });
    }

    // No enviar correo si el proceso no terminó con éxito verificado
    if (payload.status !== 'SUCCESS') {
      return jsonResponse({ ok: false, error: 'El reporte solo puede enviarse cuando status === SUCCESS.' });
    }

    var closeDateDisplay = String(payload.closeDateDisplay || '').trim();
    var openDateDisplay = String(payload.openDateDisplay || '').trim();
    if (!closeDateDisplay || !openDateDisplay) {
      return jsonResponse({ ok: false, error: 'Faltan closeDateDisplay u openDateDisplay.' });
    }

    if (!payload.imageBase64) {
      return jsonResponse({ ok: false, error: 'Falta imageBase64 de la captura de BusinessNET.' });
    }

    var rawRecipients = Array.isArray(payload.to) && payload.to.length > 0 ? payload.to : DEFAULT_RECIPIENTS;
    var recipients = rawRecipients.map(function (r) { return String(r || '').trim(); }).filter(Boolean);
    if (recipients.length === 0) {
      return jsonResponse({ ok: false, error: 'No hay destinatarios configurados.' });
    }

    var mimeType = String(payload.imageMimeType || 'image/png');
    var fileName = String(payload.imageFileName || ('cajas-' + openDateDisplay.replace(/\//g, '-') + '.png'));
    var decodedBytes = Utilities.base64Decode(String(payload.imageBase64));
    var imageBlob = Utilities.newBlob(decodedBytes, mimeType, fileName);

    var subject = String(payload.subject || ('Reporte diario de cierre y apertura de cajas - ' + openDateDisplay));
    var htmlBody = buildHtmlBody(closeDateDisplay, openDateDisplay);

    MailApp.sendEmail({
      to: recipients.join(','),
      subject: subject,
      htmlBody: htmlBody,
      inlineImages: {
        businessnet_screenshot: imageBlob
      }
    });

    return jsonResponse({
      ok: true,
      sentAt: Utilities.formatDate(new Date(), 'America/Bogota', 'yyyy-MM-dd HH:mm:ss'),
      recipientsCount: recipients.length,
      subject: subject
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

/**
 * Función de prueba controlada: envía un correo de ejemplo únicamente a tu propia cuenta
 * antes de autorizar el envío a los 11 destinatarios reales.
 */
function testSendSelf() {
  var selfEmail = Session.getActiveUser().getEmail();
  // PNG transparente 1x1 mínimo de prueba visual de plantilla
  var samplePngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  var blob = Utilities.newBlob(Utilities.base64Decode(samplePngB64), 'image/png', 'prueba.png');
  var hoy = Utilities.formatDate(new Date(), 'America/Bogota', 'dd/MM/yyyy');
  MailApp.sendEmail({
    to: selfEmail,
    subject: 'PRUEBA - Reporte diario de cierre y apertura de cajas - ' + hoy,
    htmlBody: buildHtmlBody('02/12/2026', hoy),
    inlineImages: { businessnet_screenshot: blob }
  });
}
