import { NextRequest, NextResponse } from "next/server";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { connectDB } from "@/lib/mongodb";
import Conversation from "@/lib/models/Conversation";
import Message from "@/lib/models/Message";
import Event, { EventType } from "@/lib/models/Event";
import { BOT_CONFIG, SYSTEM_INSTRUCTION } from "@/bot/config";

const MAX_HISTORY = 20;

const CONTEXT_WINDOW_MINUTES = 20;

// 🌐 Webhook Verification (GET)
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return new NextResponse(challenge, { status: 200 });
  }

  return new NextResponse("Forbidden", { status: 403 });
}

// 📩 Message Handling (POST)
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    console.log("📦 Payload recibido de Meta:", JSON.stringify(body, null, 2));

    if (body.object === "whatsapp_business_account") {
      const entry = body.entry?.[0];
      const changes = entry?.changes?.[0];
      const value = changes?.value;

      // Ignorar notificaciones de estado
      if (value?.statuses) {
        console.log("ℹ️ Notificación de estado ignorada");
        return NextResponse.json({ status: "status update ignored" });
      }

      const messages = value?.messages || [];
      const contacts = value?.contacts || [];

      // Procesar cada mensaje en el batch (aunque usualmente sea uno)
      for (const message of messages) {
        if (message?.type !== "text") {
          console.log("⚠️ Tipo de mensaje no soportado:", message?.type);
          continue;
        }

        const from = message.from;
        const text = message.text.body;
        const whatsappMessageId = message.id;

        const contact = contacts.find(
          (c: { wa_id: string }) => c.wa_id === from,
        );
        const currentContactName = contact?.profile?.name || "";

        console.log(
          `👤 Nombre del contacto (perfil WhatsApp): "${currentContactName}"`,
        );
        console.log(
          `💬 Procesando mensaje de ${currentContactName || from}: "${text}"`,
        );

        try {
          await connectDB();
          await markAsRead(whatsappMessageId);

          let conversation = await Conversation.findOne({ phoneNumber: from });

          const effectiveName =
            currentContactName || conversation?.contactName || "";

          if (!conversation) {
            conversation = await Conversation.create({
              phoneNumber: from,
              contactName: effectiveName,
              botActive: true,
              lastMessageAt: new Date(),
            });
            console.log(`📝 Nueva conversación creada para ${from}`);
          } else {
            const updateData: {
              lastMessageAt: Date;
              archived: boolean;
              contactName?: string;
            } = {
              lastMessageAt: new Date(),
              archived: false,
            };

            if (
              currentContactName &&
              currentContactName !== conversation.contactName
            ) {
              updateData.contactName = currentContactName;
            }

            await Conversation.updateOne({ _id: conversation._id }, updateData);
            if (updateData.contactName)
              conversation.contactName = updateData.contactName;
          }

          await Message.create({
            conversationId: conversation._id,
            role: "user",
            text,
            whatsappMessageId,
            timestamp: new Date(),
          });

          if (!conversation.botActive) {
            console.log(
              `🔕 Bot desactivado para ${from}. Mensaje guardado sin respuesta automática.`,
            );
            return NextResponse.json({ status: "success" });
          }

          const contextCutoff = new Date(
            Date.now() - CONTEXT_WINDOW_MINUTES * 60 * 1000,
          );
          const recentMessages = await Message.find({
            conversationId: conversation._id,
            timestamp: { $gte: contextCutoff },
          })
            .sort({ timestamp: -1 })
            .limit(MAX_HISTORY)
            .lean();

          const history = recentMessages
            .reverse()
            .slice(0, -1)
            .filter((m) => m.role === "user" || m.role === "bot")
            .map((m) => ({
              role: m.role === "user" ? ("user" as const) : ("model" as const),
              parts: [{ text: m.text }],
            }));

          console.log(
            `🧠 Consultando a Gemini para "${effectiveName || from}"...`,
          );
          const apiKey = process.env.GEMINI_API_KEY?.trim();
          if (!apiKey) throw new Error("GEMINI_API_KEY no configurada");

          const genAI = new GoogleGenerativeAI(apiKey);
          const modelNames = ["gemini-2.0-flash", "gemini-2.0-flash-lite"];
          let aiResponse = "";

          for (const modelName of modelNames) {
            try {
              const now = new Date().toLocaleString("es-AR", {
                timeZone: "America/Argentina/Buenos_Aires",
                weekday: "long",
                year: "numeric",
                month: "long",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              });

              let personalizedInstruction = SYSTEM_INSTRUCTION;

              if (effectiveName) {
                personalizedInstruction += `\n\n**Nombre de la persona**: ${effectiveName}`;
              } else {
                personalizedInstruction += `\n\n**Nombre de la persona**: Desconocido (Saludá cordialmente sin usar un nombre específico a menos que el usuario se presente en este mensaje).`;
              }

              personalizedInstruction = personalizedInstruction.replace(
                "{fecha_actual}",
                now,
              );

              const model = genAI.getGenerativeModel({
                model: modelName,
                systemInstruction: personalizedInstruction,
              });

              const chat = model.startChat({ history });
              const result = await chat.sendMessage(text);
              aiResponse = result.response.text();

              console.log(
                `🤖 Gemini (${modelName}) respondió: "${aiResponse.substring(0, 50)}..."`,
              );

              // --- Detección y Procesamiento de Eventos (Generalizado) ---
              let eventType: EventType | null = null;

              // 1. Extraer tag [EVENT: type] de la respuesta
              const eventMatch = aiResponse.match(/\[EVENT:\s*(\w+)\]/i);
              if (eventMatch) {
                const detectedType = eventMatch[1].toLowerCase() as EventType;
                const validTypes: EventType[] = [
                  "visit_proposed",
                  "visit_confirmed",
                  "price_request",
                  "vacancy_request",
                  "conversation_closed_by_admin",
                ];
                if (validTypes.includes(detectedType)) {
                  eventType = detectedType;
                }
                aiResponse = aiResponse
                  .replace(/\[EVENT:\s*\w+\]/gi, "")
                  .trim();
              }

              // 2. Heurística basada en configuración
              if (!eventType && BOT_CONFIG.eventDetection.enabled) {
                const lowerResponse = aiResponse.toLowerCase();
                const lowerUserText = text.toLowerCase();

                for (const eventConfig of BOT_CONFIG.eventDetection.types) {
                  const hasUserKeywords = eventConfig.keywords.some((k) =>
                    lowerUserText.includes(k),
                  );
                  const hasResponseKeywords =
                    eventConfig.responseKeywords?.some((k) =>
                      lowerResponse.includes(k),
                    );

                  if (hasUserKeywords || hasResponseKeywords) {
                    eventType = eventConfig.id as EventType;
                    break;
                  }
                }
              }

              if (eventType) {
                console.log(`📊 Evento detectado: ${eventType}`);
                await Event.findOneAndUpdate(
                  { conversationId: conversation._id, eventType },
                  {
                    $setOnInsert: { timestamp: new Date() },
                    $set: {
                      metadata: {
                        source: "bot_response_tagging",
                        rawMessage: aiResponse.substring(0, 100),
                        updatedAt: new Date(),
                      },
                    },
                  },
                  { upsert: true, new: true },
                );
              }
              // --------------------------------------------

              break;
            } catch (modelErr: unknown) {
              const msg =
                modelErr instanceof Error ? modelErr.message : String(modelErr);
              console.warn(`⚠️ Falló ${modelName}: ${msg}`);
            }
          }

          if (!aiResponse) throw new Error("Gemini no devolvió texto");

          await Message.create({
            conversationId: conversation._id,
            role: "bot",
            text: aiResponse,
            timestamp: new Date(),
          });

          await sendWhatsAppMessage(from, aiResponse);
          console.log("✅ Proceso completado con éxito");
        } catch (aiError: unknown) {
          const msg =
            aiError instanceof Error ? aiError.message : String(aiError);
          console.error("❌ Error procesando mensaje:", msg);
        }
      }

      return NextResponse.json({ status: "success" });
    }

    return NextResponse.json(
      { status: "not a whatsapp message" },
      { status: 404 },
    );
  } catch (error) {
    console.error("🔥 Error crítico en el Webhook:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}

// ✅ Marcar mensaje como leído
async function markAsRead(messageId: string) {
  const url = `https://graph.facebook.com/v22.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
  await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      status: "read",
      message_id: messageId,
    }),
  });
}

// ✉️ Función auxiliar para enviar mensajes via WhatsApp Cloud API
export async function sendWhatsAppMessage(to: string, text: string) {
  const url = `https://graph.facebook.com/v22.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: to,
      type: "text",
      text: { body: text },
    }),
  });

  if (!response.ok) {
    const errorData = await response.json();
    console.error("❌ WhatsApp API Error:", errorData);
  }
}
