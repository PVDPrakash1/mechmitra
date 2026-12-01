# Cloud Run ready (WebSockets supported). Deploy:
#   gcloud run deploy mechmitra --source . --region asia-south1 \
#     --set-env-vars GOOGLE_GENAI_USE_VERTEXAI=true,GOOGLE_CLOUD_PROJECT=$PROJECT,GOOGLE_CLOUD_LOCATION=us-central1 \
#     --timeout 3600 --session-affinity --allow-unauthenticated
FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
ENV PORT=8080
EXPOSE 8080
CMD ["node", "server/index.js"]
