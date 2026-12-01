'use client';
import type { ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
/** Shared controls keep Folio's established density and product-specific classes. */
export function AppButton({className='',...props}:ComponentProps<typeof Button>){return <Button variant="ghost" size="sm" className={`folio-control ${className}`} {...props}/>}
export function AppInput(props:ComponentProps<typeof Input>){return <Input {...props}/>}
export function AppTextarea(props:ComponentProps<typeof Textarea>){return <Textarea {...props}/>}
