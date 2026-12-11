/**
 * Templates de e-mail da Área de Clientes (HTML simples + texto puro).
 */

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function layout(title, bodyHtml) {
  return `<!doctype html><html lang="pt-BR"><body style="font-family:Inter,Arial,sans-serif;background:#f6f4ef;padding:24px;color:#1f2937">
<div style="max-width:520px;margin:auto;background:#fff;border-radius:14px;padding:28px">
<h2 style="margin-top:0;font-family:Montserrat,Arial,sans-serif">${escapeHtml(title)}</h2>
${bodyHtml}
<p style="font-size:12px;color:#6b7280;margin-top:28px">Booking Restaurantes · Você recebeu este e-mail porque possui uma conta na plataforma.</p>
</div></body></html>`;
}

export const EMAIL_TEMPLATES = {
  welcome: ({ firstName, appUrl }) => ({
    subject: `Bem-vindo(a) ao Booking Restaurantes, ${firstName}!`,
    html: layout(`Olá, ${firstName}!`, `<p>Sua conta foi criada com sucesso. Agora você pode reservar mesas, salvar favoritos, ativar o Modo Viagem e receber ofertas.</p>
<p><a href="${escapeHtml(appUrl)}/conta.html" style="background:#b4532a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Acessar Minha Conta</a></p>`),
    text: `Olá, ${firstName}! Sua conta foi criada. Acesse ${appUrl}/conta.html`
  }),
  password_reset: ({ firstName, resetUrl }) => ({
    subject: 'Redefinição de senha — Booking Restaurantes',
    html: layout('Redefinir senha', `<p>Olá, ${escapeHtml(firstName)}. Recebemos um pedido para redefinir sua senha. O link vale por 30 minutos.</p>
<p><a href="${escapeHtml(resetUrl)}" style="background:#b4532a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Criar nova senha</a></p>
<p style="font-size:13px;color:#6b7280">Se você não fez este pedido, ignore esta mensagem.</p>`),
    text: `Redefina sua senha em: ${resetUrl} (válido por 30 minutos)`
  }),
  travel_destination_added: ({ firstName, destination, appUrl }) => ({
    subject: `Modo Viagem: ${destination} adicionado`,
    html: layout('Boa viagem!', `<p>${escapeHtml(firstName)}, adicionamos <strong>${escapeHtml(destination)}</strong> aos seus destinos. Você receberá sugestões de restaurantes, promoções e compras coletivas para essa viagem.</p>
<p><a href="${escapeHtml(appUrl)}/conta.html#viagem">Gerenciar destinos</a></p>`),
    text: `${destination} foi adicionado ao seu Modo Viagem. ${appUrl}/conta.html#viagem`
  }),
  partner_welcome: ({ firstName, roleLabel, appUrl, panelPath }) => ({
    subject: `Cadastro de ${roleLabel} recebido — Booking Restaurantes`,
    html: layout(`Olá, ${firstName}!`, `<p>Recebemos seu cadastro como <strong>${escapeHtml(roleLabel)}</strong>. Nossa equipe fará a validação e você será avisado assim que o perfil for ativado.</p>
<p><a href="${escapeHtml(appUrl)}${escapeHtml(panelPath)}">Acessar meu painel</a></p>`),
    text: `Recebemos seu cadastro como ${roleLabel}. ${appUrl}${panelPath}`
  })
};
