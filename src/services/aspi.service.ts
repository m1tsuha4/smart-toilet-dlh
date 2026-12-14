import { apiClient } from "@/lib/api-client";

export interface AspiQrData {
  responseCode: string;
  responseMessage: string;
  referenceNo: string;
  partnerReferenceNo: string;
  qrContent: string;
  qrUrl?: string;
  qrImage?: string;
  terminalId?: string;
}

export interface AspiPaymentResponse {
  success: boolean;
  message: string;
  data: {
    responseCode: string;
    responseMessage: string;
    referenceNo: string;
    partnerReferenceNo: string;
    verificationId: string;
    localTransactionStatus: string;
    amountMatched: boolean;
    [key: string]: unknown;
  };
}

export const aspiService = {
  // BRI dinonaktifkan sementara, diganti DOKU
  // generateQr: async () => {
  //   return apiClient.post<AspiQrData>("/bri/generate-qr", {});
  // }
  generateQr: async () => {
    return apiClient.post<AspiQrData>("/doku/generate-qr", {});
  },
  // Cek status ke DOKU; kalau sudah dibayar backend mengirim payment:status lewat socket
  inquiry: async (partnerReferenceNo: string) => {
    return apiClient.post("/doku/inquiry", { partnerReferenceNo });
  },
};