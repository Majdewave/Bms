export type InterpreterActionTiming = {
  operation: string
  clickedAt: number
  requests: Array<{
    stage: string
    sentAt?: number
    responseAt?: number
  }>
}

export function startInterpreterActionTiming(operation: string): InterpreterActionTiming {
  return {
    operation,
    clickedAt: performance.now(),
    requests: [],
  }
}

export async function timeInterpreterRequest<T>(
  timing: InterpreterActionTiming,
  stage: string,
  request: (onRequestSent: () => void) => Promise<T>,
): Promise<T> {
  const measurement: InterpreterActionTiming['requests'][number] = { stage }
  timing.requests.push(measurement)
  let markedSent = false
  const markSent = () => {
    if (markedSent) return
    markedSent = true
    measurement.sentAt = performance.now()
  }

  try {
    return await request(markSent)
  } finally {
    measurement.responseAt = performance.now()
  }
}

export function logInterpreterActionTiming(timing: InterpreterActionTiming) {
  const completedRequests = timing.requests.map(request => ({
    stage: request.stage,
    clickToSendMs: request.sentAt === undefined
      ? null
      : Math.round(request.sentAt - timing.clickedAt),
    sendToResponseMs: request.sentAt === undefined || request.responseAt === undefined
      ? null
      : Math.round(request.responseAt - request.sentAt),
    clickToResponseMs: request.responseAt === undefined
      ? null
      : Math.round(request.responseAt - timing.clickedAt),
  }))

  console.info('[InterpreterTiming]', {
    operation: timing.operation,
    requests: completedRequests,
    clickToLoaderHiddenMs: Math.round(performance.now() - timing.clickedAt),
  })
}
