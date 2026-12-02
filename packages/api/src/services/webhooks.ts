import { apiClient } from "../client";

export type WebhookEvent =
  "document.created" | "document.updated" | "document.deleted" | "ocr.completed";

export interface WebhookEndpoint {
  id: string;
  name: string;
  url: string;
  events: WebhookEvent[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface WebhookDelivery {
  id: string;
  endpoint_id: string;
  event: WebhookEvent;
  status: "pending" | "delivered" | "failed" | "skipped";
  attempts: number;
  response_status: number | null;
  last_error: string | null;
  next_attempt_at: string | null;
  created_at: string;
  delivered_at: string | null;
}

interface ApiEnvelope<T> {
  data: T;
}

export const webhookService = {
  createEndpoint: async (data: {
    name: string;
    url: string;
    events: WebhookEvent[];
    is_active?: boolean;
  }): Promise<{ endpoint: WebhookEndpoint; secret: string }> => {
    const response = await apiClient.post<
      ApiEnvelope<{ endpoint: WebhookEndpoint; secret: string }>
    >("/webhooks/endpoints", data);
    return response.data.data;
  },

  listEndpoints: async (): Promise<WebhookEndpoint[]> => {
    const response = await apiClient.get<ApiEnvelope<WebhookEndpoint[]>>("/webhooks/endpoints");
    return response.data.data;
  },

  updateEndpoint: async (
    id: string,
    data: Partial<{
      name: string;
      url: string;
      events: WebhookEvent[];
      is_active: boolean;
    }>
  ): Promise<WebhookEndpoint> => {
    const response = await apiClient.patch<ApiEnvelope<WebhookEndpoint>>(
      `/webhooks/endpoints/${encodeURIComponent(id)}`,
      data
    );
    return response.data.data;
  },

  deleteEndpoint: async (id: string): Promise<void> => {
    await apiClient.delete(`/webhooks/endpoints/${encodeURIComponent(id)}`);
  },

  listDeliveries: async (endpointId?: string, limit = 50): Promise<WebhookDelivery[]> => {
    const response = await apiClient.get<ApiEnvelope<WebhookDelivery[]>>("/webhooks/deliveries", {
      params: { endpoint_id: endpointId, limit },
    });
    return response.data.data;
  },
};
