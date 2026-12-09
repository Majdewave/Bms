import { useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { toast } from 'react-toastify'
import { useTranslation } from 'react-i18next'
import { appointmentsService, type Appointment } from '@/api/appointmentsService'

export type AppointmentStatusAction = 'arrived' | 'start' | 'complete' | 'cancel' | 'noshow'

const isInProgress = (status: string) => status.trim().toLowerCase() === 'inprogress'

export function useAppointmentStatusActions(
  appointments: Appointment[],
  setAppointments: Dispatch<SetStateAction<Appointment[]>>,
) {
  const { t } = useTranslation()
  const [pendingActionByAppointmentId, setPendingActionByAppointmentId] =
    useState<Record<string, AppointmentStatusAction>>({})
  const [lockedAppointmentIds, setLockedAppointmentIds] = useState<Set<string>>(new Set())
  const lockedAppointmentIdsRef = useRef(new Set<string>())

  const replaceAppointment = (updatedAppointment: Appointment) => {
    if (!updatedAppointment || typeof updatedAppointment.id !== 'string') {
      throw new Error(t('appointments.updateFailed'))
    }

    setAppointments((currentAppointments) =>
      currentAppointments.map((appointment) =>
        appointment.id === updatedAppointment.id ? updatedAppointment : appointment,
      ),
    )
  }

  const updateStatus = async (
    appointmentId: string,
    status: string,
    action: AppointmentStatusAction,
  ) => {
    const currentInProgress = status === 'InProgress'
      ? appointments.find((appointment) =>
        appointment.id !== appointmentId && isInProgress(appointment.status))
      : undefined
    const affectedAppointmentIds = currentInProgress
      ? [appointmentId, currentInProgress.id]
      : [appointmentId]

    if (affectedAppointmentIds.some((id) => lockedAppointmentIdsRef.current.has(id))) {
      return
    }

    affectedAppointmentIds.forEach((id) => lockedAppointmentIdsRef.current.add(id))
    setLockedAppointmentIds((currentIds) => new Set([...currentIds, ...affectedAppointmentIds]))
    setPendingActionByAppointmentId((currentActions) => ({
      ...currentActions,
      [appointmentId]: action,
    }))

    try {
      if (currentInProgress) {
        const completedAppointment = await appointmentsService.updateAppointment(
          currentInProgress.id,
          { status: 'Completed' },
        )
        replaceAppointment(completedAppointment)
      }

      const updatedAppointment = await appointmentsService.updateAppointment(
        appointmentId,
        { status },
      )
      replaceAppointment(updatedAppointment)
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t('appointments.updateFailed'),
      )
    } finally {
      affectedAppointmentIds.forEach((id) => lockedAppointmentIdsRef.current.delete(id))
      setLockedAppointmentIds((currentIds) => {
        const nextIds = new Set(currentIds)
        affectedAppointmentIds.forEach((id) => nextIds.delete(id))
        return nextIds
      })
      setPendingActionByAppointmentId((currentActions) => {
        const nextActions = { ...currentActions }
        delete nextActions[appointmentId]
        return nextActions
      })
    }
  }

  return {
    updateStatus,
    isAppointmentPending: (appointmentId: string) => lockedAppointmentIds.has(appointmentId),
    isActionPending: (appointmentId: string, action: AppointmentStatusAction) =>
      pendingActionByAppointmentId[appointmentId] === action,
  }
}
